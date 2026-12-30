import json
import sys
from threading import Event, Timer

import pytest

from docuvideo_sidecar.config import Config
from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.media.edl import (
    build_edl, from_request, interval_union, output_to_source, source_to_output,
)
from docuvideo_sidecar.media.ffmpeg import Media
from docuvideo_sidecar.pipeline.export import export_package
from docuvideo_sidecar.runner import ProcessRunner


def test_edl(segments):
    edl = build_edl(4, segments)
    assert edl["outputDuration"] == 3
    assert edl["removedSegments"] == [{"srcIn": 1, "srcOut": 2}]
    assert edl["compressionRatio"] == 0.25
    assert source_to_output(edl, 1) is None
    assert source_to_output(edl, 2) == 1
    assert output_to_source(edl, 1) == 2
    assert output_to_source(edl, 3) is None
    assert interval_union([(1, 4), (0, 2), (4, 5)]) == [(0, 5)]
    assert build_edl(4, segments, True)["outputDuration"] == 4
    rust = {"originalDurationSec": 4, "clips": [
        {"segmentId": "a", "order": 1, "srcInSec": 0, "srcOutSec": 1},
    ]}
    assert from_request(rust)["outputDuration"] == 1


@pytest.mark.parametrize("field,value", [("srcIn", 0.5), ("srcOut", 5), ("order", 1),
                                         ("srcOut", float("nan"))])
def test_edl_invalid(segments, field, value):
    segments[1][field] = value
    with pytest.raises(SidecarError, match=".+") as err:
        build_edl(4, segments)
    assert err.value.code == "BAD_REQUEST"


def test_probe_thumbnail_peaks(media, source, tmp_path):
    info = media.probe(source)
    assert (info["duration"], info["width"], info["height"], info["fps"]) == (4, 160, 96, 25)
    assert info["hasAudio"] and info["codec"] == "h264"
    frames = media.thumbnails(source, [0, 2], tmp_path / "frames", width=80, image_format="png")
    from pathlib import Path

    assert all(Path(frame["path"]).read_bytes().startswith(b"\x89PNG") for frame in frames)
    peaks = media.peaks(source, 20)
    assert len(peaks) == 20 and all(0 < value <= 1 for value in peaks)


def test_export_real_video(media, source, segments, rights, tmp_path):
    narration = tmp_path / "voice.wav"
    media.ffmpeg(["-f", "lavfi", "-i", "sine=frequency=600", "-t", "3", str(narration)])
    payload = {
        "rights": rights | {"localSourceAudioApproved": True},
        "quality": {"approved": True, "originality": "reviewed fixture", "deAi": {},
                    "naturalness": {}, "subtitleSync": {
                        "maxErrorMs": 0, "crossSegment": False, "overlap": False}},
        "planConfirmed": True, "budgetApproved": True, "sourcePath": str(source),
        "edl": {"segments": segments}, "project": "项目/测试", "collection": "合集",
        "episode": 3, "revision": 2, "editPlanVersion": 5, "outputDir": str(tmp_path / "exports"),
        "source": {"id": "synthetic"}, "cues": [
            {"start": 0.15, "end": 0.8, "text": "第一段"},
            {"start": 1.12, "end": 2.9, "text": "第二段"},
        ],
        "render": {"narrationPath": str(narration), "sourceVolume": 0.3,
                   "narrationVolume": 0.8, "fadeSec": 0.1, "burnSubtitles": True},
    }
    for patch, code in [
        ({"rights": {"status": "UNKNOWN"}}, "RIGHTS_BLOCKED"),
        ({"rights": rights | {"attributionRequired": True}}, "RIGHTS_BLOCKED"),
        ({"budgetApproved": False}, "BUDGET_BLOCKED"),
        ({"cues": [{"start": 0, "end": 1.5, "text": "越段"}]}, "QUALITY_BLOCKED"),
    ]:
        with pytest.raises(SidecarError) as err:
            export_package(media, payload | patch)
        assert err.value.code == code
        assert not (tmp_path / "exports").exists()
    events = []
    result = export_package(media, payload, progress=lambda *args: events.append(args))
    package = tmp_path / "exports" / "项目_测试-合集-E003-r02"
    assert result["packagePath"] == str(package)
    out = media.probe(package / "video.mp4")
    assert out["hasAudio"] and out["duration"] == pytest.approx(3, abs=0.04)
    assert "00:00:01,120 --> 00:00:02,900" in (package / "zh-Hans.srt").read_text()
    meta = json.loads((package / "meta.json").read_text())
    assert (meta["sourceDuration"], meta["outputDuration"], meta["removedSegmentCount"]) == (4, 3, 1)
    assert len(meta["rightsSnapshotSha256"]) == 64 and result["metadata"] == meta
    assert events and all(e[0] == "render" for e in events)


def test_render_fidelity_silent_and_embedded_subtitle(media, source, segments, tmp_path):
    srt = tmp_path / "独立字幕.srt"
    srt.write_text("1\n00:00:00,100 --> 00:00:01,000\n测试\n")
    edl = build_edl(4, segments, True)
    target = tmp_path / "fidelity.mp4"
    result = media.render(source, edl, target, srt_file=srt, vertical=True)
    assert result["duration"] == 4 and not result["hasAudio"]
    assert result["height"] > result["width"]
    assert media.peaks(target, 20) == []
    streams = media.run([
        media.config.ffprobe, "-v", "error", "-select_streams", "s",
        "-show_entries", "stream=codec_name", "-of", "csv=p=0", str(target),
    ])
    assert streams.strip() == b"mov_text"


def test_missing_ffprobe(source):
    media = Media(Config(ffprobe="__not_a_real_ffprobe__"))
    with pytest.raises(SidecarError) as err:
        media.probe(source)
    assert err.value.code == "FFMPEG_NOT_FOUND"


def test_subprocess_cancel_cleans_process():
    import os

    cancel = Event()
    pids = []

    def line(pid):
        pids.append(int(pid))
        cancel.set()

    timer = Timer(3, cancel.set)
    timer.start()
    try:
        with pytest.raises(SidecarError) as err:
            ProcessRunner()(
                [sys.executable, "-u", "-c", "import os,time; print(os.getpid()); time.sleep(30)"],
                cancel_event=cancel, on_line=line,
            )
    finally:
        timer.cancel()
    assert err.value.code == "CANCELLED" and pids
    with pytest.raises(ProcessLookupError):
        os.kill(pids[0], 0)


def test_cancel_render_cleans_staging(media, source, segments, tmp_path):
    dest = tmp_path / "cancelled.mp4"
    cancel = Event()

    def progress(*_):
        cancel.set()

    with pytest.raises(SidecarError) as err:
        media.render(source, build_edl(4, segments), dest, progress=progress, cancel_event=cancel)
    assert err.value.code == "CANCELLED"
    assert sorted(item.name for item in tmp_path.iterdir()) == ["source.mp4"]


def test_preview_reordered_clips_and_fidelity():
    clips = [
        {"segmentId": "early", "order": 9, "srcInSec": 0, "srcOutSec": 4},
        {"segmentId": "late", "order": 3, "srcInSec": 4, "srcOutSec": 8},
    ]
    edl = from_request({"originalDurationSec": 8, "clips": clips})
    assert [clip["id"] for clip in edl["clips"]] == ["late", "early"]
    assert [(c["timelineIn"], c["timelineOut"]) for c in edl["clips"]] == [(0, 4), (4, 8)]
    assert [source_to_output(edl, time) for time in (0, 3, 4, 7, 8)] == [4, 7, 0, 3, None]
    assert [output_to_source(edl, time) for time in (0, 3, 4, 7, 8)] == [4, 7, 0, 3, None]
    full = from_request({"originalDurationSec": 8, "clips": clips, "fullFidelity": True})
    assert source_to_output(full, 5) == output_to_source(full, 5) == 5
    with pytest.raises(SidecarError, match="overlap"):
        from_request({"originalDurationSec": 8, "clips": [clips[0], clips[1] | {"srcInSec": 3}]})


def test_render_reordered_clips_real_pixels(media, tmp_path):
    source = tmp_path / "colors.mp4"
    media.ffmpeg([
        "-f", "lavfi", "-i", "color=red:s=64x64:r=10:d=4",
        "-f", "lavfi", "-i", "color=blue:s=64x64:r=10:d=4",
        "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "libx264", str(source),
    ])
    edl = from_request({"sourceDuration": 8, "clips": [
        {"srcIn": 4, "srcOut": 8}, {"srcIn": 0, "srcOut": 4},
    ]})
    output = tmp_path / "reordered.mp4"
    assert media.render(source, edl, output)["duration"] == pytest.approx(8, abs=0.05)

    def center_rgb(time):
        data = media.ffmpeg(["-ss", str(time), *media.local_input(output), "-frames:v", "1",
                             "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"])
        return tuple(data)

    r, _, b = center_rgb(1)
    assert b > 220 and r < 30
    r, _, b = center_rgb(5)
    assert r > 220 and b < 30


def test_render_retries_one_stall_before_publishing(media, source, tmp_path, segments):
    from pathlib import Path

    expected_output = tmp_path / "retry.mp4"
    attempts = []
    progress = []

    def runner(argv, **kwargs):
        if "-progress" in argv:
            staged = Path(argv[-1])
            attempts.append(staged)
            if len(attempts) == 1:
                staged.write_bytes(b"incomplete")
                raise SidecarError("PROCESS_STALLED", "Fixture stall")
            assert not staged.exists() and not expected_output.exists()
        return media.run(argv, **kwargs)

    engine = Media(media.config, runner=runner)
    result = engine.render(source, build_edl(4, segments), expected_output,
                           progress=lambda *event: progress.append(event))
    assert result["duration"] == 3
    assert len(attempts) == 2 and not attempts[0].parent.exists()
    assert any("Retrying" in status for _, _, status in progress)
