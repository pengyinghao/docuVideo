import json
import sys
from pathlib import Path

import pytest

from docuvideo_sidecar.config import Config
from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.media.edl import build_edl
from docuvideo_sidecar.media.ffmpeg import Media
from docuvideo_sidecar.pipeline.ingest import Ingest, classify, fingerprint
from docuvideo_sidecar.pipeline.providers import LocalHTTPProvider, provider_error
from docuvideo_sidecar.pipeline.script import de_ai_check, generate_script_candidates, timing
from docuvideo_sidecar.pipeline.segment import segment_video
from docuvideo_sidecar.pipeline.subtitle import (
    FasterWhisperProvider, align_fallback, align_segment, remap_cues, srt,
)
from docuvideo_sidecar.pipeline.voice import PiperProvider, naturalness_check, synthesize
from docuvideo_sidecar.runner import CommandFailed


def test_segment_provider_and_offline(source, media):
    class VLM:
        def infer(self, operation, payload):
            assert operation == "segment" and payload["frames"][0]["jpegBase64"]
            assert set(payload) == {"materialId", "srcIn", "srcOut", "frames"}
            return {"reasonType": "repeat", "reason": "相似", "confidence": 0.83,
                    "sceneSummary": "彩色运动图案", "modelVersion": "mock-v1"}

    real = segment_video(media, source, VLM())
    assert real["segments"][0]["reasonType"] == "repeat"
    assert real["segments"][0]["status"] == "keep"
    assert real["segments"][0]["evidence"]
    offline = segment_video(media, source)
    assert offline["segments"][-1]["srcOut"] == 4
    assert offline["segments"][0]["modelVersion"] == "visual-heuristic-v1"
    assert offline["revisionId"] != real["revisionId"]


@pytest.mark.parametrize(("limit", "expected_calls"), [(None, 8), (2, 2), (0, 10)])
def test_segment_model_budget_preserves_scan(tmp_path, limit, expected_calls):
    path = tmp_path / "video"
    path.write_bytes(b"video")
    calls = []

    class SampleMedia:
        def visual_samples(self, path, interval, cancel):
            return 10, [(index, bytes([255 * (index % 2)])) for index in range(10)]

        def jpeg_at(self, path, timestamp, cancel):
            return b"jpeg"

    class VLM:
        def infer(self, operation, body):
            calls.append(body["srcIn"])
            return {"reasonType": "keep", "reason": "样本", "confidence": .9,
                    "sceneSummary": "彩条", "modelVersion": "mock-v1"}

    opts = {} if limit is None else {"max_model_segments": limit}
    segments = segment_video(SampleMedia(), path, VLM(), **opts)["segments"]
    assert len(calls) == expected_calls
    assert len(set(calls)) == expected_calls
    assert [(s["srcIn"], s["srcOut"]) for s in segments] == [(i, i + 1) for i in range(10)]
    assert all(s["status"] == "keep" and s["evidence"] for s in segments)
    assert [s["srcIn"] for s in segments if s["modelVersion"] == "mock-v1"] == calls
    assert all(s["needsReview"] for s in segments if s["modelVersion"] == "visual-heuristic-v1")


def test_piper_executable_falls_back_to_interpreter_sibling(tmp_path, monkeypatch):
    bin_dir = tmp_path / "venv" / "bin"
    bin_dir.mkdir(parents=True)
    piper = bin_dir / "piper"
    piper.touch()
    piper.chmod(0o755)
    monkeypatch.setattr(sys, "executable", str(bin_dir / "python"))
    monkeypatch.setenv("PATH", str(tmp_path))
    assert PiperProvider(Config()).executable() == str(piper)
    assert PiperProvider(Config(piper_bin=str(tmp_path / "missing"))).executable() is None
    from_path = tmp_path / "piper"
    from_path.symlink_to(piper)
    assert PiperProvider(Config()).executable() == str(from_path)


def test_model_errors_and_fallback(media, source):
    provider = LocalHTTPProvider("", "")
    with pytest.raises(SidecarError) as err:
        segment_video(media, source, provider, allow_fallback=False)
    assert err.value.code == "MODEL_MISSING"
    fallback = segment_video(media, source, provider)
    assert fallback["segments"][0]["fallbackError"]["code"] == "MODEL_MISSING"
    assert provider_error(MemoryError()).code == "MEMORY_INSUFFICIENT"
    with pytest.raises(SidecarError) as missing:
        FasterWhisperProvider("").transcribe(source)
    assert missing.value.code == "MODEL_MISSING"


def test_script_policy_and_timing(segments):
    clip = segments[0] | {"title": "source title", "description": "source copy", "sceneSummary": "彩条"}

    class LLM:
        def infer(self, task, body):
            assert task == "script"
            assert "source copy" not in repr(body) and "source title" not in repr(body)
            return {"candidates": ["彩条移动。"]}

    with pytest.raises(SidecarError) as err:
        generate_script_candidates(clip)
    assert err.value.code == "INVALID_TRANSITION"
    assert generate_script_candidates(clip, confirmed=True)["stub"]
    real = generate_script_candidates(clip, LLM(), confirmed=True, chars_per_sec=4)
    assert real["candidates"][0]["timing"]["fits"]
    report = de_ai_check("值得一提的是，首先看。首先听。" + "字" * 27)
    assert {hit["type"] for hit in report["hits"]} == {"template", "connector", "longSentence"}
    assert timing("四五六七", 1, 4, 0.2)["fits"] is False


def test_voice_revision_and_subtitle(media, tmp_path, segments):
    class TTS:
        def synthesize(self, text, voice_id, params, output):
            if voice_id == "voice-warm-female":
                raise SidecarError("MODEL_MISSING", "test fallback")
            media.ffmpeg(["-f", "lavfi", "-i", "sine=frequency=700", "-t", "1.4", str(output)])

    segment = {"id": "c", "confirmed": True, "text": "画面移动。颜色变换。"}
    out = tmp_path / "c-r02.wav"
    result = synthesize(media, segment, "voice-warm-female", {}, out, TTS(),
                        fallback_voice_id="voice-docu-male", voice_rights_approved=True)
    assert result["voiceId"] == "voice-docu-male" and out.is_file()
    quality = naturalness_check(media, out, segment["text"])
    assert quality["requiresListening"] and quality["duration"] == pytest.approx(1.4)
    with pytest.raises(SidecarError):
        synthesize(media, segment | {"locked": True}, "voice-docu-male", {}, tmp_path / "new.wav", TTS())
    aligned = align_segment(media, {"text": segment["text"], "confirmed": True,
                                    "audioPath": str(out), "sourceStart": 2,
                                    "edl": {"sourceDuration": 4, "segments": segments}})
    assert aligned["cues"][0]["start"] == 1
    assert aligned["cues"][-1]["end"] == 2.4
    assert all(cue["needsReview"] for cue in aligned["cues"])
    assert "00:00:01,000 --> 00:00:01,700" in srt(aligned["cues"])
    with pytest.raises(SidecarError):
        align_fallback("字幕", 1.4, max_duration=0.7)
    mapped = remap_cues([{"start": 0.5, "end": 2.5, "text": "跨越删段"}], build_edl(4, segments))
    assert [(cue["start"], cue["end"]) for cue in mapped] == [(0.5, 1), (1, 1.5)]


def test_ingest_mock_subprocess_and_dedup(media, source, rights, tmp_path):
    import shutil

    calls = []
    url = "https://youtu.be/abcdefghijk"
    silent = tmp_path / "silent.mp4"
    media.ffmpeg(["-i", str(source), "-an", "-c:v", "copy", str(silent)])

    def runner(argv, **kwargs):
        if argv[0] != "yt-dlp":
            return media.run(argv, **kwargs)
        calls.append(argv)
        assert "--no-write-subs" in argv and "--no-write-auto-subs" in argv
        assert "--no-write-info-json" in argv and "--ignore-config" in argv
        if "--simulate" in argv:
            return json.dumps({
                "id": "abcdefghijk", "title": "sample", "description": "discard",
                "subtitles": {"en": "discard"}, "acodec": "none", "format_id": "137",
                "url": "https://origin.example/video",
            }).encode()
        assert "-c" in argv and argv[argv.index("-f") + 1] == "137[acodec=none][protocol=https]"
        shutil.copyfile(silent, Path(argv[argv.index("-o") + 1]))
        kwargs["on_line"]("transfer: 55.0%")
        return b""

    ingest = Ingest(Media(runner=runner))
    metadata = ingest.parse_url(url)
    assert metadata["id"] == "abcdefghijk" and "description" not in metadata
    assert "subtitles" not in metadata
    with pytest.raises(SidecarError) as err:
        ingest.download(url, tmp_path / "blocked", rights={})
    assert err.value.code == "RIGHTS_BLOCKED" and len(calls) == 1
    events = []
    dest = tmp_path / "fetched.mkv"
    result = ingest.download(url, dest, lambda *args: events.append(args), rights=rights)
    assert result["rawFingerprint"] == fingerprint(silent) and events[0][1] == 55
    assert result["fingerprint"] == result["publishedFingerprint"] == fingerprint(dest)
    assert result["metadata"]["rawFingerprint"] == fingerprint(silent)
    assert result["metadata"]["validatorVerified"] is False
    with pytest.raises(SidecarError) as err:
        ingest.download(url, tmp_path / "duplicate.mkv", rights=rights,
                        known_fingerprints=[result["fingerprint"]])
    assert err.value.code == "DUPLICATE_ASSET"
    local = ingest.import_local(source, tmp_path / "imported.mp4", rights=rights)
    assert local["metadata"]["hasAudio"] and local["fingerprint"] == fingerprint(source)
    assert local["rawFingerprint"] == local["publishedFingerprint"] == local["fingerprint"]
    assert local["metadata"]["rawFingerprint"] == local["fingerprint"]
    with pytest.raises(SidecarError) as err:
        ingest.import_local(source, tmp_path / "duplicate.mp4", rights=rights,
                            known_fingerprints=[local["fingerprint"]])
    assert err.value.code == "DUPLICATE_ASSET"


@pytest.mark.parametrize("error,code", [
    ("HTTP 429", "INGEST_RATE_LIMITED"), ("Sign in", "INGEST_LOGIN_REQUIRED"),
    ("Connection timed out", "INGEST_NETWORK"), ("Video unavailable", "INGEST_UNAVAILABLE"),
])
def test_ingest_failure_classification(error, code):
    assert classify(error).code == code


def test_subtitle_asr_sync_keeps_large_coarse_shift_advisory(media, tmp_path):
    audio = tmp_path / "narration.wav"
    media.ffmpeg(["-f", "lavfi", "-i", "sine=frequency=600", "-t", "1", str(audio)])

    class Asr:
        def transcribe(self, path, cancel_event):
            assert path == audio
            return [{"text": "画面改变", "start": 0.4, "end": 0.95}]

    result = align_segment(media, {"audioPath": str(audio), "text": "画面改变。",
                                   "confirmed": True, "checkAsr": True, "outputStart": 2},
                           provider=Asr())
    assert not result["cues"][0]["needsReview"]
    assert result["asrCues"][0]["start"] == 2.4
    assert result["syncReview"]["matchedCueCount"] == 1
    assert result["syncReview"]["baselineP95Ms"] == 400
    assert result["syncReview"]["p95Ms"] == 0
    assert not result["syncReview"]["hardThresholdExceeded"]


@pytest.mark.parametrize(("local_change", "actual", "reuses", "verified"), [
    (False, None, False, False),
    (False, "etag-1", True, True),
    (False, "etag-2", False, False),
    (True, None, False, False),
])
def test_ingest_checkpoint_identity(media, source, rights, tmp_path, monkeypatch,
                                    local_change, actual, reuses, verified):
    import shutil
    from threading import Event

    from docuvideo_sidecar.runner import check_cancel

    silent = tmp_path / "silent.mp4"
    media.ffmpeg(["-i", str(source), "-an", "-c:v", "copy", str(silent)])
    cancel = Event()
    resumed = []
    canonical = "https://www.youtube.com/watch?v=abcdefghijk"
    resume = {"sourceUrl": canonical, "formatId": "137", "rangeSupported": True,
              "validator": "etag-1"}

    def runner(argv, **kwargs):
        if argv[0] != "yt-dlp":
            return media.run(argv, **kwargs)
        if "--simulate" in argv:
            return json.dumps({"format_id": "137", "acodec": "none",
                               "url": "https://source.example/stable"}).encode()
        path = Path(argv[argv.index("-o") + 1])
        partial = path.with_name(path.name + ".part")
        if not resumed:
            partial.write_bytes(b"partial")
            resumed.append(False)
            cancel.set()
            check_cancel(cancel)
        resumed.append(partial.exists())
        partial.unlink(missing_ok=True)
        shutil.copyfile(silent, path)
        return b""

    ingest = Ingest(Media(runner=runner))
    dest = tmp_path / "resume.mkv"
    with pytest.raises(SidecarError) as err:
        ingest.download(canonical, dest, cancel_event=cancel, rights=rights, resume_identity=resume)
    assert err.value.code == "CANCELLED" and not dest.exists()
    cancel.clear()
    if local_change:
        resume["validator"] = "etag-2"
    monkeypatch.setattr("docuvideo_sidecar.pipeline.ingest.resource_validator", lambda url: actual)
    result = ingest.download(canonical, dest, cancel_event=cancel, rights=rights, resume_identity=resume)
    assert resumed == [False, reuses]
    assert result["metadata"]["validatorVerified"] is verified
    assert not media.probe(dest)["hasAudio"]
    assert not dest.with_name(f".{dest.name}.download").exists()


@pytest.mark.parametrize(("voice", "params", "code"), [
    ("voice-news-anchor", {}, "MODEL_MISSING"),
    ("zh-gentle", {}, "BAD_REQUEST"),
    ("voice-docu-male", {"pauseLevel": 1}, "BAD_REQUEST"),
    ("voice-docu-male", {"speed": True}, "BAD_REQUEST"),
    ("voice-docu-male", {"pitch": 25}, "BAD_REQUEST"),
    ("voice-docu-male", {"pauseMs": -1}, "BAD_REQUEST"),
    ("voice-docu-male", {"pronunciations": {"字": 1}}, "BAD_REQUEST"),
])
def test_voice_gate_and_parameters(media, tmp_path, voice, params, code):
    segment = {"id": "c", "confirmed": True, "text": "合成测试。"}
    with pytest.raises(SidecarError) as exc:
        synthesize(media, segment, voice, params, tmp_path / "voice.wav", None)
    assert exc.value.code == code
    assert not (tmp_path / "voice.wav").exists()


def test_voice_canonical_params_passthrough(media, tmp_path):
    params = {"speed": 1.5, "pitch": 2, "pauseMs": 100, "pronunciations": {"甲": "假"}}

    class TTS:
        def synthesize(self, text, voice_id, actual_params, output):
            assert voice_id == "voice-docu-male"
            assert actual_params == params
            media.ffmpeg(["-f", "lavfi", "-i", "sine=frequency=700", "-t", "0.25", str(output)])

    output = tmp_path / "voice.wav"
    result = synthesize(media, {"id": "test", "confirmed": True, "text": "甲乙。"},
                        "voice-docu-male", params, output, TTS())
    assert result["voiceId"] == "voice-docu-male" and output.is_file()


@pytest.mark.parametrize("opt_out", [False, True])
def test_default_subtitle_word_anchor(media, tmp_path, opt_out):
    audio = tmp_path / "narration.wav"
    media.ffmpeg(["-f", "lavfi", "-i", "sine=frequency=700", "-t", "2", str(audio)])

    class ASR:
        def ready(self):
            return True

        def transcribe(self, path, cancel_event=None):
            assert not opt_out
            words = [{"start": .5, "end": .75, "text": "画"},
                     {"start": .75, "end": 1, "text": "面"}]
            return [{"start": .5, "end": 1, "text": "画面", "words": words}]

    payload = {"text": "画面。", "audioPath": str(audio), "confirmed": True}
    result = align_segment(media, payload | ({"checkAsr": False} if opt_out else {}), provider=ASR())
    cue = result["cues"][0]
    assert (cue["start"], cue["end"]) == ((0, 2) if opt_out else (.5, 1))
    assert result["alignment"] == ("durationWeighted" if opt_out else "asrAnchored")


def test_forced_subtitles_tolerate_asr_edits_and_use_known_text(media, tmp_path):
    audio = tmp_path / "narration.wav"
    media.ffmpeg(["-f", "lavfi", "-i", "sine=frequency=700", "-t", "8", str(audio)])
    truth = [(1.0, 2.0), (4.5, 5.5)]
    text = "清晨列车准时到站。工作人员开始检查。完全漏识一段。"

    class Asr:
        def transcribe(self, path, cancel_event):
            return [{"text": line, "start": start, "end": end, "words": [
                {"text": char, "start": start + i / len(line),
                 "end": start + (i + 1) / len(line), "probability": .96}
                for i, char in enumerate(line)
            ]} for line, (start, end) in zip(("晴晨列车准石到站", "工作员开始检查"), truth)]

    payload = {"text": text, "audioPath": str(audio), "confirmed": True, "alignment": "forced"}
    baseline = align_segment(media, payload | {"checkAsr": False}, provider=Asr())
    result = align_segment(media, payload, provider=Asr())

    def boundary_error(cues):
        return sum(abs(cue["start"] - start) + abs(cue["end"] - end)
                   for cue, (start, end) in zip(cues, truth))

    assert result["alignment"] == "forced"
    assert "".join(cue["text"] for cue in result["cues"]) == text
    assert boundary_error(result["cues"]) < boundary_error(baseline["cues"])
    assert result["forcedAlignment"] == {"anchoredCueCount": 2, "fallbackCueCount": 1}
    assert [cue["timingSource"] for cue in result["cues"]] == [
        "forcedAsr", "forcedAsr", "durationWeighted",
    ]
    assert result["cues"][0]["startMs"] == 1000
    assert result["cues"][1]["endMs"] == 5500
    assert result["cues"][2]["confidence"] == .35
    assert result["syncReview"]["hardThresholdExceeded"]


def test_forced_subtitles_keep_low_probability_and_missing_asr_on_baseline(media, tmp_path):
    audio = tmp_path / "narration.wav"
    media.ffmpeg(["-f", "lavfi", "-i", "sine=frequency=700", "-t", "2", str(audio)])

    class Asr:
        def transcribe(self, path, cancel_event):
            return [{"text": "画面", "start": .5, "end": 1,
                     "words": [{"text": "画面", "start": .5, "end": 1, "probability": .1}]}]

    payload = {"text": "画面。", "audioPath": str(audio), "confirmed": True, "alignment": "forced"}
    result = align_segment(media, payload, provider=Asr())
    missing = align_segment(media, {"text": "画面。", "audioDuration": 2,
                                    "confirmed": True, "alignment": "forced"})
    assert result["alignment"] == missing["alignment"] == "durationWeighted"
    assert result["cues"][0]["startMs"] == 0
    assert result["syncReview"]["hardThresholdExceeded"]
    assert result["forcedAlignment"]["fallbackCueCount"] == 1



@pytest.mark.parametrize(("asr_start", "expected_error"), [(1.0, 0), (.6, 400)])
def test_fully_forced_subtitles_measure_asr_disagreement(media, tmp_path, asr_start, expected_error):
    audio = tmp_path / "narration.wav"
    media.ffmpeg(["-f", "lavfi", "-i", "sine=frequency=700", "-t", "3", str(audio)])

    class Asr:
        def transcribe(self, path, cancel_event):
            return [{"text": "画面变化", "start": asr_start, "end": 2,
                     "words": [{"text": "画面变化", "start": 1., "end": 2., "probability": .96}]}]

    result = align_segment(media, {
        "text": "画面变化。", "audioPath": str(audio), "confirmed": True, "alignment": "forced",
    }, provider=Asr())
    assert result["forcedAlignment"] == {"anchoredCueCount": 1, "fallbackCueCount": 0}
    review = result["syncReview"]
    assert review["baselineMaxErrorMs"] == 1000
    assert review["baselineWarning"] and review["requiresManualReview"]
    assert review["maxErrorMs"] == expected_error
    assert review["hardThresholdExceeded"] == (expected_error > 300)


def test_ingest_stops_oversized_partial_and_removes_checkpoint(media, tmp_path, rights):
    def runner(argv, **kwargs):
        assert argv[0] == "yt-dlp"
        if "--simulate" in argv:
            return b'{"format_id":"137","acodec":"none","url":"https://video.example/test"}'
        assert argv[argv.index("--max-filesize") + 1] == "32"
        path = Path(argv[argv.index("-o") + 1])
        path.with_suffix(".part").write_bytes(bytes(33))
        kwargs["on_line"]("transfer: 55.0%")

    config = Config(work_dir=tmp_path, ingest_max_bytes=32)
    dest = tmp_path / "large.mkv"
    with pytest.raises(SidecarError) as error:
        Ingest(Media(config, runner=runner)).download("https://youtu.be/abcdefghijk", dest, rights=rights)
    assert error.value.code == "INGEST_SIZE_LIMIT"
    assert not dest.exists() and not (tmp_path / ".large.mkv.download").exists()


def test_ingest_range_transfers_remaining_bytes_after_interruption(media, source, tmp_path, rights, monkeypatch):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from urllib.request import Request, urlopen

    from test_http import serving

    source_video = tmp_path / "silent.mp4"
    media.ffmpeg(["-i", str(source), "-an", "-c:v", "copy", str(source_video)])
    data = source_video.read_bytes()
    split = len(data) // 2
    ranges = []

    class RangeServer(BaseHTTPRequestHandler):
        def do_GET(self):
            span = self.headers.get("Range")
            ranges.append(span)
            offset = split if span else 0
            self.send_response(206 if span else 200)
            self.send_header("Content-Length", str(len(data) - offset))
            if span:
                self.send_header("Content-Range", f"bytes {offset}-{len(data)-1}/{len(data)}")
            self.end_headers()
            self.wfile.write(data[split:] if span else data[:split])

    original = "https://www.youtube.com/watch?v=abcdefghijk"
    resume = {"sourceUrl": original, "formatId": "137", "rangeSupported": True, "validator": "etag-1"}
    monkeypatch.setattr("docuvideo_sidecar.pipeline.ingest.resource_validator", lambda _: "etag-1")

    from http.client import IncompleteRead

    with serving(ThreadingHTTPServer(("127.0.0.1", 0), RangeServer)) as endpoint:
        def runner(argv, **kwargs):
            if argv[0] != "yt-dlp":
                return media.run(argv, **kwargs)
            if "--simulate" in argv:
                return b'{"format_id":"137","acodec":"none","url":"https://test.googlevideo.com/file"}'
            output = Path(argv[argv.index("-o") + 1])
            partial = output.with_suffix(".part")
            headers = {"Range": f"bytes={partial.stat().st_size}-"} if partial.exists() else {}
            with urlopen(Request(endpoint, headers=headers), timeout=3) as response:
                try:
                    received = response.read()
                except IncompleteRead as exc:
                    partial.write_bytes(exc.partial)
                    raise CommandFailed("connection closed")
                assert response.status == 206
                with partial.open("ab") as stream:
                    stream.write(received)
                partial.replace(output)
            return b""

        dest = tmp_path / "resume.mkv"
        result = Ingest(Media(Config(work_dir=tmp_path), runner=runner), attempts=2).download(
            original, dest, rights=rights, resume_identity=resume,
        )
    assert ranges == [None, f"bytes={split}-"]
    assert result["rawFingerprint"] == fingerprint(source_video)
    assert result["metadata"]["validatorVerified"]
    assert not (tmp_path / ".resume.mkv.download").exists()
