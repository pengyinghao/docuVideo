import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path

from ..contracts import number, seconds_to_us, US
from ..errors import require
from ..media.edl import from_request
from ..media.ffmpeg import DEFAULT_X264_CRF, DEFAULT_X264_PRESET, publish_directory
from ..lifecycle import staging_directory
from ..runner import check_cancel
from .ingest import validate_rights
from .subtitle import srt


def package_name(project, collection, episode, revision):
    def clean(value):
        require(isinstance(value, str), "Project and collection names must be strings")
        name = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", value).strip(" .")
        require(name, "Project and collection names cannot be empty")
        return name.encode("utf-8")[:100].decode("utf-8", errors="ignore")

    require(type(episode) is int and 1 <= episode <= 999999, "Invalid episode number")
    require(type(revision) is int and 1 <= revision <= 999999, "Invalid revision number")
    return f"{clean(project)}-{clean(collection)}-E{episode:03d}-r{revision:02d}"


def export_package(media, payload, *, progress=None, cancel_event=None):
    rights = payload.get("rights", {})
    validate_rights(rights)
    needs_attribution = (
        rights.get("attributionRequired") is True
        or str(rights.get("status", "")).upper() == "CC"
        or str(rights.get("licenseType", "")).upper().startswith(("CC BY", "CC-BY"))
    )
    if needs_attribution:
        require(isinstance(rights.get("attribution"), str) and rights["attribution"].strip(),
                "Attribution is required for this license", "RIGHTS_BLOCKED")
    snapshot = {"rights": rights, **{key: payload[key] for key in (
        "projectId", "materialId", "exportId", "editPlanVersion",
    ) if key in payload}}
    snapshot_sha256 = hashlib.sha256(
        json.dumps(snapshot, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                   allow_nan=False).encode("utf-8")
    ).hexdigest()
    quality = payload.get("quality", {})
    require(payload.get("planConfirmed") is True, "Edit plan is not confirmed", "INVALID_TRANSITION")
    require(payload.get("budgetApproved") is True, "Export budget approval is required", "BUDGET_BLOCKED")
    require(quality.get("approved") is True, "Quality review approval is required", "QUALITY_BLOCKED")
    sync = quality.get("subtitleSync", {})
    require(type(sync.get("maxErrorMs")) in (int, float)
            and 0 <= sync["maxErrorMs"] <= 300
            and sync.get("crossSegment") is False and sync.get("overlap") is False,
            "Subtitle synchronization exceeds hard limits or is unverified", "QUALITY_BLOCKED")
    options = payload.get("render", {})
    require(isinstance(options, dict), "Invalid render options")
    default_speed = number(options.get("speed", 1), 0.5, 2, "speed")
    timing = options.get("timing", "output")
    require(timing in ("output", "beforeSpeed"), "Invalid render timing")
    bgm_path = options.get("bgmPath")
    bgm_volume = number(options.get("bgmVolume", 0.15), 0, 1, "bgmVolume")
    if "bgmPath" in options:
        require(isinstance(bgm_path, str) and bgm_path, "Invalid bgmPath")
        require(rights.get("bgmApproved") is True, "BGM use requires approval", "RIGHTS_BLOCKED")
    source = payload["sourcePath"]
    info = media.validate_video(source, cancel_event)
    edl = from_request(payload["edl"], info["duration"], default_speed=default_speed)
    name = package_name(payload["project"], payload["collection"], payload["episode"], payload["revision"])
    destination = Path(payload["outputDir"]).resolve() / name
    require(not destination.exists(), "Export revision already exists", "INVALID_TRANSITION")
    if options.get("sourceVolume", 0):
        require(rights.get("localSourceAudioApproved") is True,
                "Source audio use requires separate approval", "RIGHTS_BLOCKED")
    cues = payload["cues"]
    require(isinstance(cues, list), "Expected subtitle cues")
    intervals = []
    cursor = 0
    for clip in edl["clips"]:
        if timing == "beforeSpeed":
            end = cursor + seconds_to_us(clip["srcOut"]) - seconds_to_us(clip["srcIn"])
            intervals.append((cursor, end, clip))
            cursor = end
        else:
            intervals.append((seconds_to_us(clip["outputIn"]), seconds_to_us(clip["outputOut"]), clip))

    mapped_cues = []
    for cue in cues:
        require(type(cue["start"]) in (float, int) and type(cue["end"]) in (float, int),
                "Subtitle times must be numbers")
        require(0 <= cue["start"] < cue["end"], "Invalid subtitle interval", "QUALITY_BLOCKED")
        start, end = seconds_to_us(cue["start"]), seconds_to_us(cue["end"])
        interval = next((i for i in intervals if i[0] <= start < end <= i[1]), None)
        require(interval is not None, "Subtitle crosses a clip boundary", "QUALITY_BLOCKED")
        if timing == "beforeSpeed":
            origin, _, clip = interval
            offset = seconds_to_us(clip["outputIn"])
            start, end = ((offset + round((t - origin) / clip["speed"])) / US for t in (start, end))
            cue = cue | {"start": start, "end": end}
        mapped_cues.append(cue)
    display_warnings = []
    captions = srt(mapped_cues, max_duration=edl["outputDuration"], display_warnings=display_warnings)
    readability = {"status": ("needsReview" if display_warnings else
                              "pass" if mapped_cues else "notEvaluated"),
                   "cueCount": len(mapped_cues), "warnings": display_warnings,
                   "source": "mapped-srt", "engine": "subtitle-display-rules"}
    destination.parent.mkdir(parents=True, exist_ok=True)
    with staging_directory(media.config.work_dir, destination.parent) as work:
        stage = Path(work) / "package"
        stage.mkdir()
        caption_path = stage / "zh-Hans.srt"
        caption_path.write_text(captions, encoding="utf-8")
        output = media.render(
            source, edl, stage / "video.mp4", narration_path=options.get("narrationPath"),
            source_volume=options.get("sourceVolume", 0),
            narration_volume=options.get("narrationVolume", 1),
            source_audio_authorized=rights.get("localSourceAudioApproved") is True,
            srt_file=caption_path if captions and options.get("burnSubtitles") else None,
            burn_subtitles=bool(captions and options.get("burnSubtitles")),
            fade_sec=options.get("fadeSec", 0), vertical=options.get("vertical", False),
            retime_narration=timing == "beforeSpeed",
            bgm_path=bgm_path, bgm_volume=bgm_volume, bgm_fade_sec=options.get("bgmFadeSec", 0),
            bgm_authorized=rights.get("bgmApproved") is True,
            loudness_norm=options.get("loudnessNorm", True),
            bgm_ducking=options.get("bgmDucking", True), encoder=options.get("encoder", "libx264"),
            preset=options.get("preset", DEFAULT_X264_PRESET), crf=options.get("crf", DEFAULT_X264_CRF),
            progress=progress, cancel_event=cancel_event,
        )
        metadata = {
            "project": payload["project"], "collection": payload["collection"],
            "episode": payload["episode"], "revision": payload["revision"],
            "editPlanVersion": payload["editPlanVersion"], "source": payload["source"],
            "rights": rights, "quality": quality | {"subtitleReadability": readability},
            "render": options | {key: output[key] for key in (
                "width", "height", "fps", "frameRate", "frameCount", "videoDuration",
                "loudnessNorm", "bgmDucking", "encoder",
            )} | {key: output[key] for key in ("preset", "crf") if key in output},
            "rightsSnapshotSha256": snapshot_sha256,
            **{key: snapshot[key] for key in ("projectId", "materialId", "exportId") if key in snapshot},
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "audioDisclosure": "如使用 AI 预置声线，请核对发布平台标注要求。",
            "sourceDuration": edl["sourceDuration"], "outputDuration": edl["outputDuration"],
            "renderedDuration": output["duration"], "removedDuration": edl["removedDuration"],
            "removedSegmentCount": len(edl["removedSegments"]), "removedSegments": edl["removedSegments"],
        }
        if bgm_path is not None:
            metadata["bgm"] = {"path": bgm_path, "volume": bgm_volume,
                               "fadeSec": options.get("bgmFadeSec", 0), "rights": rights}
        if any(clip["speed"] != 1 for clip in edl["clips"]):
            metadata["clips"] = edl["clips"]
        files = ["video.mp4", "zh-Hans.srt", "meta.json"]
        if needs_attribution:
            (stage / "attribution.txt").write_text(rights["attribution"] + "\n", encoding="utf-8")
            files.append("attribution.txt")
        metadata["files"] = files
        (stage / "meta.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n",
                                        encoding="utf-8")
        check_cancel(cancel_event)
        publish_directory(stage, destination)
    return {"status": "completed", "packagePath": str(destination), "files": files, "metadata": metadata}
