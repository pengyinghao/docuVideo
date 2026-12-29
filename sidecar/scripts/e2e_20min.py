"""Repeatable Python-only 20 minute integration run with synthetic picture/audio."""
import argparse
import json
import resource
import sys
from pathlib import Path
from tempfile import mkdtemp
from threading import Event
from time import monotonic

from docuvideo_sidecar.config import Config
from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.media.ffmpeg import Media
from docuvideo_sidecar.server import operations

RIGHTS = {"status": "OWNED", "evidenceRef": "generated lavfi fixture", "scopeApproved": True,
          "validNow": True, "localSourceAudioApproved": True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--allow-placeholder-voice", action="store_true")
    args = parser.parse_args()
    config = Config.from_env()
    config.work_dir.mkdir(parents=True, exist_ok=True)
    directory = Path(mkdtemp(prefix="e2e-20min-", dir=config.work_dir)).resolve()
    media = Media(config)
    ops = operations(media)
    event = Event()
    elapsed = {}
    started = monotonic()

    def stage(name, fn, *args, **kwargs):
        start = monotonic()
        value = fn(*args, **kwargs)
        elapsed[name] = round(monotonic() - start, 3)
        return value

    def task(kind, payload):
        return ops[kind](payload, lambda *_: None, event)

    source = directory / "source.mp4"
    stage("fixture", media.ffmpeg, [
        "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=2",
        "-f", "lavfi", "-i", "anullsrc=r=22050:cl=mono",
        "-t", "1200", "-vf", "drawbox=color=black:t=fill:enable='between(t,540,659.99)'",
        "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", str(source),
    ])
    probe = stage("probe", task, "media.probe", {"path": str(source)})
    assert probe["duration"] == 1200 and probe["hasAudio"]
    visual = stage("segment", task, "pipeline.segment",
                   {"path": str(source), "sampleInterval": 10, "useModel": False})
    segments = visual["segments"]
    assert all(item["status"] == "keep" and item["evidence"] for item in segments)
    dark = [item for item in segments if item["reasonType"] == "no_info"
            and 540 <= item["srcIn"] < item["srcOut"] <= 660]
    assert dark
    # The test operator confirms the known black interval as one removal.
    kept_first = {"id": "first", "order": 1, "srcIn": 0, "srcOut": 540, "status": "keep",
                  "sceneSummary": "合成彩色测试图案持续变化。"}
    vision_sample = None
    if config.inference_url and config.vlm_model:
        excerpt = directory / "vision-excerpt.mp4"
        media.ffmpeg([
            *media.local_input(source), "-t", "3", "-an", "-vf", "scale=320:-2",
            "-c:v", "libx264", str(excerpt),
        ])
        vision_sample = stage("visionModelSample", task, "pipeline.segment", {
            "path": str(excerpt), "sampleInterval": 1, "allowFallback": False,
        })
        kept_first["sceneSummary"] = vision_sample["segments"][0]["sceneSummary"]
    kept_second = {"id": "second", "order": 3, "srcIn": 660, "srcOut": 1200, "status": "keep"}
    edl = {"sourceDuration": 1200, "segments": [
        kept_first, {"id": "dark", "order": 2, "srcIn": 540, "srcOut": 660, "status": "removed"}, kept_second,
    ]}
    preview = stage("edl", task, "edl.preview", edl | {"sourceTimes": [540, 660], "outputTimes": [540]})
    assert preview["outputDuration"] == 1080 and preview["removedDuration"] == 120
    assert preview["sourceToOutput"] == [{"time": 540, "mappedTime": None}, {"time": 660, "mappedTime": 540}]
    assert task("edl.preview", edl | {"fullFidelity": True})["outputDuration"] == 1200
    draft = "彩色图案在画面中不断变化。"
    script = stage("script", task, "pipeline.script",
                   {"segment": kept_first, "planConfirmed": True, "draft": draft})
    # Approve deterministic fixture text so ASR evidence is comparable across runs.
    voice_path = directory / "narration.wav"
    voice_draft = {"segment": {"id": "first", "confirmed": True, "text": draft, "availableSec": 540},
                   "voiceId": "voice-docu-male", "outPath": str(voice_path)}
    try:
        voice = stage("voice", task, "pipeline.voice", voice_draft)
        mp3 = stage("regenerateMp3", task, "pipeline.voiceRegenerate",
                    voice_draft | {"outPath": str(directory / "narration-r2.mp3")})
    except SidecarError as exc:
        if not args.allow_placeholder_voice or voice_path.exists():
            raise
        stage("voicePlaceholder", media.ffmpeg, [
            "-f", "lavfi", "-i", "anullsrc=r=22050:cl=mono", "-t", "3", str(voice_path),
        ])
        voice, mp3 = {"placeholder": True, "error": exc.as_dict()}, None
    asr_ready = config.models()["asr"]["available"] and not voice.get("placeholder")
    subtitles = stage("subtitle", task, "pipeline.subtitle", {
        "confirmed": True, "audioPath": str(voice_path), "text": draft, "edl": edl,
        "sourceStart": 0, "checkAsr": bool(asr_ready),
    })

    export = {"sourcePath": str(source), "source": {"fixture": "ffmpeg lavfi"},
              "project": "E2E", "collection": "Synthetic", "episode": 1, "revision": 1,
              "editPlanVersion": 1, "outputDir": str(directory), "planConfirmed": True,
              "budgetApproved": True, "edl": edl, "rights": RIGHTS,
              "cues": subtitles["cues"], "render": {"narrationPath": str(voice_path)},
              # Fixture export approval exercises the contract. This recorded value is
              # a test input, independent of the separately reported ASR review.
              "quality": {"approved": True, "fixtureApproval": True, "subtitleSync": {
                  "maxErrorMs": 0, "crossSegment": False, "overlap": False}},
              }
    blocks = [
        ({"rights": {"status": "UNKNOWN"}}, "RIGHTS_BLOCKED"),
        ({"budgetApproved": False}, "BUDGET_BLOCKED"),
        ({"quality": {"approved": True, "subtitleSync": {
            "maxErrorMs": 301, "crossSegment": False, "overlap": False}}}, "QUALITY_BLOCKED"),
    ]
    review = subtitles["syncReview"]
    measured_gate = False
    if review and review["hardThresholdExceeded"]:
        blocks.append(({"quality": {"approved": True, "subtitleSync": {
            "maxErrorMs": review["maxErrorMs"], "crossSegment": False, "overlap": False,
        }}}, "QUALITY_BLOCKED"))
        measured_gate = True
    for patch, code in blocks:
        try:
            task("export", export | patch)
        except SidecarError as exc:
            assert exc.code == code
        else:
            raise AssertionError(f"Expected export error {code}")

    result = stage("export", task, "export", export)
    package = Path(result["packagePath"])
    output = media.probe(package / "video.mp4")
    assert output["duration"] == 1080 and output["hasVideo"] and output["hasAudio"]
    subtitle_stream = json.loads(media.run([
        config.ffprobe, "-v", "error", "-show_streams", "-show_packets", "-of", "json",
        str(package / "zh-Hans.srt"),
    ]))
    assert subtitle_stream["streams"][0]["codec_type"] == "subtitle" and subtitle_stream["packets"]
    metadata = json.loads((package / "meta.json").read_text())
    assert metadata["removedDuration"] == 120 and metadata["renderedDuration"] == 1080
    unit = 1024 if sys.platform != "darwin" else 1
    report = {
        "stageSeconds": elapsed, "wallSeconds": round(monotonic() - started, 3),
        "pythonMaxRssMiB": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * unit / 1048576, 2),
        "largestChildMaxRssMiB": round(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss * unit / 1048576, 2),
        "source": probe, "output": output, "visualSegments": len(segments), "darkSuggestions": len(dark),
        "visualModel": segments[0]["modelVersion"], "visionModelSample": vision_sample, "scriptModel": script["modelVersion"],
        "scriptFallback": script["fallbackError"], "scriptRoutedFrom": script.get("routedFrom"), "voice": voice, "regeneratedMp3": mp3,
        "alignment": subtitles["alignment"], "subtitleCues": subtitles["cues"],
        "asrCues": subtitles["asrCues"], "syncReview": subtitles["syncReview"],
        "exportApproval": "synthetic fixture input; ASR disagreement reported separately",
        "measuredAsrGateBlocked": measured_gate,
        "subtitlePacketCount": len(subtitle_stream["packets"]), "package": str(package),
        "packageBytes": {name: (package / name).stat().st_size for name in result["files"]},
    }
    (directory / "evidence.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
