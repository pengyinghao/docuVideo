import json
import struct
import wave
from fractions import Fraction

import pytest

from docuvideo_sidecar.media.edl import from_request


@pytest.fixture
def numbered_source(media, tmp_path):
    # The background brightness encodes the frame number. The stripe moves
    # independently and stays visible in the center of the portrait crop.
    raw = tmp_path / "numbered.yuv"
    raw.write_bytes(b"".join(
        (bytes([32 + 3 * frame]) * 64) * 24
        + bytes([32 + 3 * frame]) * (22 + frame % 18)
        + b"\xff" * 3 + bytes([32 + 3 * frame]) * (39 - frame % 18)
        + (bytes([32 + 3 * frame]) * 64) * 11
        + b"\x80" * (64 * 36 // 2)
        for frame in range(60)
    ))
    audio = tmp_path / "step.wav"
    with wave.open(str(audio), "wb") as wav:
        wav.setparams((1, 2, 48000, 0, "NONE", "not compressed"))
        wav.writeframes(struct.pack("<h", 16000) * 24000 + struct.pack("<h", -16000) * 24000)
    source = tmp_path / "numbered.mp4"
    media.ffmpeg([
        "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "64x36",
        "-framerate", "60", *media.local_input(raw), *media.local_input(audio),
        "-c:v", "libx264", "-crf", "0", "-c:a", "aac", str(source),
    ])
    return source


@pytest.mark.parametrize("encoder", ["libx264", "h264_videotoolbox"])
@pytest.mark.parametrize(("vertical", "clips", "expected"), [
    (False, [{"srcIn": 0.6, "srcOut": 0.8}, {"srcIn": 0.1, "srcOut": 0.3}],
     [*range(36, 48), *range(6, 18)]),
    (True, [{"srcIn": 0.6, "srcOut": 0.786, "speed": 2},
            {"srcIn": 0.105, "srcOut": 0.281, "speed": 0.5}],
     [36, 38, 40, 42, 44, 46, 7, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11,
      12, 12, 13, 13, 14, 14, 15, 15, 16, 16]),
])
def test_render_uses_one_frame_grid(media, numbered_source, tmp_path, vertical, clips, expected, encoder):
    edl = from_request({"clips": clips}, 1)
    out = tmp_path / "export.mp4"
    info = media.render(numbered_source, edl, out, vertical=vertical, encoder=encoder)
    print(f"60 fps seam (vertical={vertical}): {info['encoder']}")
    assert info["frameCount"] == len(expected) == round(edl["outputDuration"] * 60)
    assert info["frameRate"] == info["nominalFrameRate"] == "60"
    assert info["videoDuration"] == pytest.approx(len(expected) / 60, abs=1e-6)
    assert abs(info["duration"] - edl["outputDuration"]) <= 1 / 60
    if vertical:
        assert (info["width"], info["height"]) == (1080, 1920)
    frames = json.loads(media.run([
        media.config.ffprobe, "-v", "error", "-select_streams", "v:0",
        "-show_frames", "-show_entries", "frame=pts", "-of", "json", str(out),
    ]))["frames"]
    assert [frame["pts"] * Fraction(info["timeBase"]) for frame in frames] == [
        Fraction(index, 60) for index in range(len(expected))
    ]

    def frame_codes(path, filters=""):
        # Reproduce portrait geometry for the source reference independently of the EDL.
        pixels = media.ffmpeg([
            *media.local_input(path), "-vf", filters + "scale=16:16,format=gray",
            "-f", "rawvideo", "pipe:1",
        ])
        # The top-left pixel is clear of the moving stripe after center cropping.
        return pixels[::256]

    codes = frame_codes(out)
    portrait = (
        "scale=1080:1920:force_original_aspect_ratio=increase:"
        "force_divisible_by=2:reset_sar=1,crop=1080:1920,format=yuv420p,"
    ) if vertical else ""
    reference = frame_codes(numbered_source, portrait)
    assert all(value > 10 for value in codes)
    assert [min(range(len(reference)), key=lambda i: abs(reference[i] - value))
            for value in codes] == expected


def test_render_fades_source_audio_at_join(media, numbered_source, tmp_path):
    edl = from_request({"clips": [
        {"srcIn": 0.6, "srcOut": 0.8}, {"srcIn": 0.1, "srcOut": 0.3},
    ]}, 1)
    out = tmp_path / "audio-join.mp4"
    media.render(numbered_source, edl, out, source_volume=1, source_audio_authorized=True)
    pcm = media.pcm(out)
    join = 1600  # pcm() uses 8 kHz.
    assert pcm[join - 80] < -14000 and pcm[join + 80] > 14000
    assert abs(pcm[join] - pcm[join - 1]) < 1500
    assert max(abs(sample) for sample in pcm[join - 3:join + 3]) < 2500


def test_render_keeps_audio_tail_when_source_picture_ends(media, numbered_source, tmp_path):
    extended = tmp_path / "longer-audio.mp4"
    media.ffmpeg([
        *media.local_input(numbered_source), "-map", "0:v:0", "-map", "0:a:0",
        "-c:v", "copy", "-af", "apad=whole_dur=1.1", "-c:a", "aac", str(extended),
    ])
    duration = media.probe(extended)["duration"]
    assert duration == pytest.approx(1.1, abs=0.001)
    edl = from_request({"clips": [{"srcIn": 0.9, "srcOut": duration}]}, duration)
    info = media.render(extended, edl, tmp_path / "tail.mp4")
    assert info["frameCount"] == 12
    assert info["videoDuration"] == 0.2
