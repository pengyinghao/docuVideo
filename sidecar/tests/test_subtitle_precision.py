import json
import os
import subprocess
import sys
from pathlib import Path
import wave

import pytest

from docuvideo_sidecar.media.edl import build_edl
from docuvideo_sidecar.pipeline.subtitle import align_fallback, align_segment, anchor_to_asr, remap_cues, srt
from docuvideo_sidecar.pipeline.subtitle_match import align_tokens, match_text, word_bounds


def test_weighted_match_handles_homophone_insert_delete_and_written_numbers():
    left = match_text("清晨ＡＩ于二〇二四年开通了。")
    right = match_text("晴晨AI啊于2024年开通。")
    mapping = align_tokens(left, right, [.96] * len(right))
    assert mapping[0] == (0, 4)
    assert mapping[left.index("于")][0] == right.index("于")
    assert mapping[left.index("通")][0] == right.index("通")
    assert len(mapping) < len(left)
    assert match_text("两千零二十四") == match_text("２０２４")
    assert match_text("3.5") == match_text("三点五")


def test_word_times_keep_partial_overlaps_and_drop_only_timed_duplicate():
    words = [
        {"start": 1.25, "end": 1.9, "text": "列车", "probability": .91},
        {"start": .3, "end": 1.4, "text": "清晨", "probability": .97},
        {"start": .31, "end": 1.4, "text": "清晨", "probability": .7},
        {"start": 1.9, "end": 2.01, "text": "列车", "probability": .97},
    ]
    text, bounds, _ = word_bounds([{"words": words}], 2)
    assert text == "清晨列车列车"
    assert bounds[-1][1] == 2
    assert all(a[1] <= b[0] for a, b in zip(bounds, bounds[1:]))


def test_acoustic_boundaries_remove_head_tail_and_follow_reordered_speed(media, tmp_path):
    path = tmp_path / "narration.wav"
    rate = 24000

    def pulse(sec):
        return b"\x00\x10\x00\xf0" * round(sec * rate / 2)

    with wave.open(str(path), "wb") as out:
        out.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        out.writeframes(bytes(24000) + pulse(1) + bytes(14400) + pulse(.9) + bytes(14400))

    class ASR:
        def transcribe(self, audio, cancel_event):
            return [{"text": "晴晨到了江边的灯亮了", "start": .35, "end": 2.4, "words": [
                {"text": "晴晨到了", "start": .35, "end": 1.35, "probability": .96},
                {"text": "江边的灯亮了", "start": 1.97, "end": 2.4, "probability": .96},
            ]}]

    text = "清晨到了。江边的灯亮了！"
    clips = [{"srcIn": 1, "srcOut": 5, "order": 2, "speed": 1.25},
             {"srcIn": 6, "srcOut": 8, "order": 1, "speed": 2}]
    result = align_segment(media, {"text": text, "confirmed": True, "audioPath": str(path),
                                   "checkAsr": True, "alignment": "forced", "sourceStart": 1,
                                   "edl": {"sourceDuration": 8, "clips": clips}}, provider=ASR())
    cues = result["cues"]
    expected = [(1.4, 2.2), (2.44, 3.16)]
    for cue, (start, end) in zip(cues, expected, strict=True):
        assert (cue["start"], cue["end"]) == pytest.approx((start, end), abs=.01)
        assert cue["timingSource"] == "forcedAsr"
    assert [c["startMs"] for c in cues] == [1400, 2440]
    assert "".join(c["text"] for c in cues) == text
    assert not result["syncReview"]["hardThresholdExceeded"]
    assert "00:00:02,440 --> 00:00:03,160" in srt(cues, max_duration=4.2)
    remapped = remap_cues([{"start": 1.5, "end": 2.5, "startMs": 1500, "endMs": 2500, "text": text}],
                         build_edl(8, [c | {"id": str(i), "status": "keep"} for i, c in enumerate(clips)]))
    assert (remapped[0]["startMs"], remapped[0]["endMs"]) == (1400, 2200)


def test_long_transcript_preserves_later_anchors_after_omission():
    phrases = [f"第{i:03d}列车经过北部河谷。" for i in range(360)]
    cues = align_fallback("".join(phrases), 720)
    segments = [{"text": phrase, "start": i * 2 + .2, "end": i * 2 + 1.4}
                for i, phrase in enumerate(phrases)
                if not 75 <= i < 153]
    assert anchor_to_asr(cues, segments, 0, 720, forced=True) >= len(segments) - 2
    assert "".join(cue["text"] for cue in cues) == "".join(phrases)
    assert cues[-1]["start"] == 718.2
    assert all(a["start"] < a["end"] <= b["start"] for a, b in zip(cues, cues[1:]))
    assert srt(cues, max_duration=720).count(" --> ") == 360


def test_visual_wrapping_keeps_copy_and_srt_uses_at_most_two_lines():
    text = "“" + "清晨河面微微泛光列车经过山谷" * 4 + "AI2024传回样本。”  "
    cues = align_fallback(text, 12)
    assert "".join(cue["text"] for cue in cues) == text
    assert any("lineBreak" in cue for cue in cues)
    blocks = srt(cues).strip().split("\n\n")
    assert all(3 <= len(block.splitlines()) <= 4 for block in blocks)


def test_real_tts_matrix_regression():
    if not os.environ.get("DOCUVIDEO_TEST_SUBTITLE_MATRIX"):
        pytest.skip("Requires locally generated Piper and Kokoro benchmark evidence")
    root = Path(__file__).resolve().parents[1]
    directory = root / ".tmp/subtitle-research"
    subprocess.run([sys.executable, "-B", str(directory / "benchmark.py")], cwd=root, check=True)
    data = json.loads((directory / "results.json").read_text())
    assert len(data["cases"]) == 16
    for case in data["cases"]:
        assert case["metrics"]["forced"]["cueCount"] == 16
    metrics = data["metrics"]["forced"]
    assert metrics["anchored"] >= data["metrics"]["oldForced"]["anchored"]
    assert all(metrics[key] == 0 for key in ("outOfBounds", "overlap", "backwards", "nonpositive"))
    assert metrics["meanMs"] <= min(50, data["metrics"]["oldForced"]["meanMs"])
    assert metrics["p95Ms"] <= min(100, data["metrics"]["oldForced"]["p95Ms"])


def test_repeated_partial_clause_uses_its_own_monotonic_acoustic_window(media, tmp_path, monkeypatch):
    path = tmp_path / "speech.wav"
    path.touch()
    monkeypatch.setattr(media, "probe", lambda *_: {"duration": 12, "hasAudio": True, "hasVideo": False})
    monkeypatch.setattr("docuvideo_sidecar.pipeline.subtitle.silence_intervals",
                        lambda *_: [(1.4, 2), (3.4, 4), (5.4, 6), (7.4, 8), (9.4, 10)])
    complete = "沿旧铁路向北。"
    partial = "USB记录传回。"
    text = (complete + partial + complete) * 2

    class ASR:
        def transcribe(self, *_):
            return [{"text": phrase, "start": 2 * index + .05, "end": 2 * index + 1.35}
                    for index, phrase in enumerate((complete, "记录传回", complete) * 2)]

    result = align_segment(media, {"text": text, "audioPath": str(path), "confirmed": True,
                                   "checkAsr": True, "alignment": "forced"}, provider=ASR())
    cues = result["cues"]
    assert "".join(cue["text"] for cue in cues) == text
    assert [cue["start"] for cue in cues if cue.get("partialAnchor")] == [2, 8]
    assert all(a["end"] <= b["start"] for a, b in zip(cues, cues[1:]))
    assert result["syncReview"]["requiresManualReview"]
    assert result["syncReview"]["hardThresholdExceeded"]


def test_display_warning_uses_serialized_duration_and_two_line_wrap(media):
    from docuvideo_sidecar.pipeline.script import speech_char_count
    from docuvideo_sidecar.pipeline.subtitle_layout import LINE_WIDTH, _width

    text = "清晨河面微微泛光列车经过山谷" * 4 + "AI2024传回样本。"
    result = align_segment(media, {"text": text, "confirmed": True, "audioDuration": 2.001})
    cues = result["cues"]
    blocks = [block.splitlines() for block in srt(cues).strip().split("\n\n")]
    assert "".join("".join(block[2:]) for block in blocks) == text
    for cue, block in zip(cues, blocks, strict=True):
        assert 1 <= len(block[2:]) <= 2
        assert all(_width(line) <= LINE_WIDTH for line in block[2:])
        shown_ms = cue["endMs"] - cue["startMs"]
        assert cue.get("displayWarning", False) == (
            shown_ms < 600 or speech_char_count("".join(block[2:])) * 1000 > 12 * shown_ms
        )
        assert srt([dict(cue, lineBreak=None)]) == srt([cue])
