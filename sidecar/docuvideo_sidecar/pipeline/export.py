import json
import re
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory

from ..errors import require
from ..media.edl import from_request
from ..media.ffmpeg import publish_directory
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
    quality = payload.get("quality", {})
    require(payload.get("planConfirmed") is True, "Edit plan is not confirmed", "INVALID_TRANSITION")
    require(payload.get("budgetApproved") is True, "Export budget approval is required", "BUDGET_BLOCKED")
    require(quality.get("approved") is True, "Quality review approval is required", "QUALITY_BLOCKED")
    sync = quality.get("subtitleSync", {})
    require(type(sync.get("maxErrorMs")) in (int, float)
            and 0 <= sync["maxErrorMs"] <= 300
            and sync.get("crossSegment") is False and sync.get("overlap") is False,
            "Subtitle synchronization exceeds hard limits or is unverified", "QUALITY_BLOCKED")
    source = payload["sourcePath"]
    info = media.validate_video(source, cancel_event)
    edl = from_request(payload["edl"], info["duration"])
    name = package_name(payload["project"], payload["collection"], payload["episode"], payload["revision"])
    destination = Path(payload["outputDir"]).resolve() / name
    require(not destination.exists(), "Export revision already exists", "INVALID_TRANSITION")
    options = payload.get("render", {})
    require(isinstance(options, dict), "Invalid render options")
    if options.get("sourceVolume", 0):
        require(rights.get("localSourceAudioApproved") is True,
                "Source audio use requires separate approval", "RIGHTS_BLOCKED")
    cues = payload["cues"]
    require(isinstance(cues, list), "Expected subtitle cues")
    intervals = [(c["outputIn"], c["outputOut"]) for c in edl["clips"]]
    for cue in cues:
        require(any(start <= cue["start"] < cue["end"] <= end for start, end in intervals),
                "Subtitle crosses a clip boundary", "QUALITY_BLOCKED")
    captions = srt(cues, max_duration=edl["outputDuration"])
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=destination.parent) as work:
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
            progress=progress, cancel_event=cancel_event,
        )
        metadata = {
            "project": payload["project"], "collection": payload["collection"],
            "episode": payload["episode"], "revision": payload["revision"],
            "editPlanVersion": payload["editPlanVersion"], "source": payload["source"],
            "rights": rights, "render": options, "quality": quality,
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "audioDisclosure": "如使用 AI 预置声线，请核对发布平台标注要求。",
            "sourceDuration": edl["sourceDuration"], "outputDuration": edl["outputDuration"],
            "renderedDuration": output["duration"], "removedDuration": edl["removedDuration"],
            "removedSegmentCount": len(edl["removedSegments"]), "removedSegments": edl["removedSegments"],
        }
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
