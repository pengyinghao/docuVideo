import json
from pathlib import Path

import pytest

from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.media.edl import from_request, map_interval, output_to_source, source_to_output
from docuvideo_sidecar.pipeline.export import export_package
from docuvideo_sidecar.pipeline.ingest import Ingest
from docuvideo_sidecar.pipeline.style import analyze_style
from docuvideo_sidecar.runner import CommandFailed


def test_search_projects_flat_metadata_with_default_and_limit(media):
    entries = [
        {"id": "abcdefghijk", "title": "标题", "duration": 25, "channel": "频道",
         "description": "private fixture text", "subtitles": {"en": []}, "url": "file:///secret",
         "license": "CC BY", "thumbnail": "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"},
        {"id": "ABCDEFGHIJK", "thumbnail": "https://foreign.invalid/track", "duration": -1},
    ]

    def runner(args, **_):
        assert {"--flat-playlist", "--simulate", "--yes-playlist", "--no-write-description",
                "--no-write-subs", "--no-write-info-json"} <= set(args)
        assert args[-2:] == ["--", "ytsearch10:自然 纪录片"]
        assert args[args.index("--print") + 1] == "%(.{id,title,duration,thumbnail,channel,uploader})j"
        return "\n".join(json.dumps(entry) for entry in entries).encode()

    media.run = runner
    result = Ingest(media).search("  自然 纪录片  ", project_id="project-1")
    first, second = result["candidates"]
    assert first == {
        "id": "abcdefghijk", "title": "标题", "durationSec": 25, "uploader": "频道",
        "thumbnail": "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
        "webpageUrl": "https://www.youtube.com/watch?v=abcdefghijk", "rightsStatus": "unknown",
    }
    assert second["durationSec"] is None and "foreign.invalid" not in second["thumbnail"]
    media.run = lambda *_args, **_kw: b""
    assert Ingest(media).search("无结果", 20) == {"candidates": []}
    media.run = lambda *_args, **_kw: b"\n".join(json.dumps(e).encode() for e in entries)
    assert len(Ingest(media).search("limit", 1)["candidates"]) == 1


@pytest.mark.parametrize(("query", "limit"), [
    ("  ", 10), ("a" * 201, 10), ("x\ny", 10), ("q", 21), ("q", 0), ("q", True), ("q", 2.5),
])
def test_search_validation_before_runner(media, query, limit):
    media.run = lambda *_args, **_kw: pytest.fail("Runner must not be called")
    with pytest.raises(SidecarError, match="Invalid search query|limit") as error:
        Ingest(media).search(query, limit)
    assert error.value.code == "BAD_REQUEST"


@pytest.mark.parametrize(("stderr", "code"), [
    ("HTTP Error 429", "INGEST_RATE_LIMITED"), ("connection timed out", "INGEST_NETWORK"),
    ("HTTP Error 403", "INGEST_UNAVAILABLE"), ("sign in to continue", "INGEST_UNAVAILABLE"),
    ("unknown extractor error", "INGEST_FAILED"),
])
def test_search_error_classification(media, stderr, code):
    def runner(*_, **__):
        raise CommandFailed(stderr)

    media.run = runner
    with pytest.raises(SidecarError) as error:
        Ingest(media).search("documentary")
    assert error.value.code == code


def test_search_invalid_response(media):
    media.run = lambda *_args, **_kw: b"not-json"
    with pytest.raises(SidecarError) as error:
        Ingest(media).search("documentary")
    assert error.value.code == "INGEST_FAILED"


def test_edl_speed_override_maps_and_keeps_removed_source_duration(segments):
    segments[2]["speed"] = 0.5
    edl = from_request({"sourceDuration": 4, "segments": segments, "speed": 2})
    assert edl["outputDuration"] == 4.5
    assert edl["removedDuration"] == 1 and edl["compressionRatio"] == 0.25
    assert source_to_output(edl, 0.5) == 0.25
    assert source_to_output(edl, 0.999999) == 0.499999
    assert output_to_source(edl, 2.5) == 3
    assert map_interval(edl, 0.5, 2.5) == [(0.25, 0.5), (0.5, 1.5)]


@pytest.mark.parametrize("speed", [0.49, 2.1, True, "2", float("nan"), None])
def test_edl_rejects_bad_speed(speed):
    with pytest.raises(SidecarError) as error:
        from_request({"sourceDuration": 4, "clips": [{"srcIn": 0, "srcOut": 4, "speed": speed}]})
    assert error.value.code == "BAD_REQUEST"


def _export_payload(source, segments, rights, tmp_path):
    return {
        "rights": rights, "planConfirmed": True, "budgetApproved": True,
        "quality": {"approved": True, "subtitleSync": {
            "maxErrorMs": 0, "crossSegment": False, "overlap": False,
        }},
        "sourcePath": str(source), "edl": {"segments": segments},
        "project": "项目", "collection": "合集", "episode": 1, "revision": 1,
        "editPlanVersion": 1, "outputDir": str(tmp_path / "exports"),
        "source": {"id": "synthetic"},
        "cues": [{"start": 1.2, "end": 2.8, "text": "变速字幕"}],
    }


def test_advanced_export_speed_vertical_bgm_and_narration(media, source, tmp_path, segments, rights):
    bgm, voice = tmp_path / "bed.wav", tmp_path / "narration.wav"
    for path, freq, length in [(bgm, 330, 0.35), (voice, 600, 1.25)]:
        media.ffmpeg(["-f", "lavfi", "-i", f"sine=frequency={freq}", "-t", str(length), str(path)])
    payload = _export_payload(source, segments, rights, tmp_path)
    payload["render"] = {"speed": 2, "timing": "beforeSpeed", "vertical": True, "sourceVolume": 0.2,
                         "narrationPath": str(voice), "bgmPath": str(bgm), "width": 1920, "height": 1080,
                         "bgmVolume": 0.2, "bgmFadeSec": 0.1}
    payload["cues"][0]["text"] = "测试字幕" * 10
    payload["rights"] |= {"localSourceAudioApproved": True}
    with pytest.raises(SidecarError) as missing_rights:
        export_package(media, payload)
    assert missing_rights.value.code == "RIGHTS_BLOCKED"
    payload["rights"]["bgmApproved"] = True
    with pytest.raises(SidecarError) as missing_file:
        export_package(media, payload | {"render": payload["render"] | {
            "bgmPath": str(tmp_path / "missing.wav"),
        }})
    assert missing_file.value.code == "NOT_FOUND"
    result = export_package(media, payload)
    destination = Path(result["packagePath"])
    out = media.validate_video(destination / "video.mp4")
    assert (out["width"], out["height"], out["hasAudio"]) == (1080, 1920, True)
    assert out["duration"] == pytest.approx(1.5, abs=1 / 25)
    assert "00:00:00,600 --> 00:00:01,400" in (destination / "zh-Hans.srt").read_text()
    meta = json.loads((destination / "meta.json").read_text())
    assert (meta["render"]["width"], meta["render"]["height"]) == (out["width"], out["height"])
    assert meta["render"]["frameCount"] == out["frameCount"] == 38
    assert meta["render"]["frameRate"] == out["frameRate"] == "25"
    assert meta["render"]["videoDuration"] == out["videoDuration"] == 1.52
    assert meta["bgm"] == {"volume": 0.2, "fadeSec": 0.1, "path": str(bgm), "rights": payload["rights"]}
    assert meta["outputDuration"] == 1.5 and meta["removedDuration"] == 1
    readability = meta["quality"]["subtitleReadability"]
    assert readability["status"] == "needsReview"
    assert readability["warnings"] == [{
        "cueIndex": 0, "startMs": 600, "endMs": 1400, "lineCount": 3,
        "codes": ["HIGH_READING_RATE", "TOO_MANY_LINES"],
    }]


@pytest.fixture
def references(media, tmp_path):
    paths = []
    for name, interval in [("fast", 1), ("slow", 2)]:
        path = tmp_path / f"{name}.mp4"
        media.ffmpeg([
            "-f", "lavfi", "-i", "color=black:s=160x90:r=12:d=4",
            "-f", "lavfi", "-i", "sine=frequency=550:duration=4",
            "-vf", f"negate=enable='mod(floor(t/{interval}),2)'",
            "-c:v", "libx264", "-c:a", "aac", str(path),
        ])
        paths.append(str(path))
    return paths


def test_style_fast_slow_and_missing_model(media, references):
    class MissingAsr:
        def ready(self):
            return False

    payload = {"videoPaths": references, "sampleText": "快门。独有文字！"}
    profile = analyze_style(media, payload, provider=MissingAsr())["styleProfile"]
    features = profile["features"]
    fast, slow = features["videos"]
    assert [fast["cutCount"], slow["cutCount"]] == [3, 1]
    assert [fast["avgShotDurationSec"], slow["avgShotDurationSec"]] == [1, 2]
    assert features["durationSec"] == 8
    assert features["avgShotDurationSec"] == pytest.approx(8 / 6)
    assert features["activeAudioRatio"] > 0.99
    assert features["speechRatio"] is None and features["musicRatio"] is None
    assert profile["engine"] == "ffmpeg-heuristic"
    assert profile["fallbackCodes"] == ["MODEL_MISSING"]
    assert features["sampleTextStats"]["sentenceCount"] == 2
    assert "独有文字" not in json.dumps(profile, ensure_ascii=False)
    with pytest.raises(SidecarError) as error:
        analyze_style(media, payload | {"allowFallback": False}, provider=MissingAsr())
    assert error.value.code == "MODEL_MISSING"


def test_style_asr_returns_statistics_only(media, references):
    class MockAsr:
        def ready(self):
            return True

        def transcribe(self, path, cancel):
            assert path.suffix == ".wav" and path.is_file()
            return [{"start": 0, "end": 2, "text": "可识别语音"}]

    profile = analyze_style(media, {"videoPaths": references}, provider=MockAsr())["styleProfile"]
    assert profile["engine"] == "ffmpeg-heuristic+faster-whisper"
    assert profile["features"]["speechCharsPerSec"] == 2.5
    assert profile["features"]["speechRatio"] == 0.5
    assert "可识别语音" not in json.dumps(profile, ensure_ascii=False)


def test_style_rejects_audio_only_and_missing(media, tmp_path):
    path = tmp_path / "audio.wav"
    media.ffmpeg(["-f", "lavfi", "-i", "sine=frequency=550:duration=1", str(path)])
    for target, code in [(path, "INVALID_MEDIA"), (path.with_name("missing.mp4"), "NOT_FOUND")]:
        with pytest.raises(SidecarError) as error:
            analyze_style(media, {"videoPaths": [str(target)], "useModel": False})
        assert error.value.code == code


def test_bgm_only_exports_looped_audio_with_original_muted(media, source, tmp_path, segments, rights):
    bgm = tmp_path / "loop.wav"
    media.ffmpeg(["-f", "lavfi", "-i", "sine=frequency=320", "-t", "0.25", str(bgm)])
    payload = _export_payload(source, segments, rights | {"bgmApproved": True}, tmp_path)
    result = export_package(media, payload | {"render": {"bgmPath": str(bgm)}})
    video = Path(result["packagePath"]) / "video.mp4"
    assert media.probe(video)["hasAudio"]
    assert min(media.peaks(video, 12)) > 0


def test_subtitle_alignment_uses_speed_in_output_time(media):
    from docuvideo_sidecar.pipeline.subtitle import align_segment

    result = align_segment(media, {
        "text": "这是测试。", "confirmed": True, "audioDuration": 2,
        "edl": {"sourceDuration": 4, "speed": 2, "clips": [{"srcIn": 1, "srcOut": 4}]},
        "sourceStart": 2,
    })
    assert [(cue["start"], cue["end"]) for cue in result["cues"]] == [(0.5, 1.5)]
