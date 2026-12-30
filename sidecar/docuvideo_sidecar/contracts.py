import math
import re
from pathlib import Path

from .errors import require

US = 1_000_000
MAX_REFERENCE_PATHS = 50
REFERENCE_VIDEO_SUFFIXES = {".mp4", ".mkv", ".mov", ".webm", ".m4v", ".avi"}


def validate_reference_suffix(path):
    require(Path(path).suffix.lower() in REFERENCE_VIDEO_SUFFIXES,
            "Reference path must have a supported video extension")


def seconds_to_us(value):
    require(
        type(value) in (int, float) and math.isfinite(value) and 0 <= value <= 1e9,
        "Expected a finite nonnegative time in seconds",
    )
    return round(value * US)


def local_file(path):
    file = Path(path).resolve()
    require(file.is_file(), "Local media file not found", "NOT_FOUND")
    return file


def number(value, minimum, maximum, name):
    require(type(value) in (int, float) and minimum <= value <= maximum, f"Invalid {name}")
    return value



def validate_id(value, field):
    require(isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value),
            f"Invalid {field}")


def bind_request(payload, roots):
    require(isinstance(payload, dict), "payload must be an object")
    bound = dict(payload)
    for field in ("projectId", "materialId", "exportId"):
        if field in payload:
            validate_id(payload[field], field)

    def bind_path(obj, field, label=None):
        value = obj[field]
        label = field if label is None else label
        require(isinstance(value, str) and Path(value).is_absolute() and "\x00" not in value,
                f"{label} must be an absolute path")
        try:
            path = Path(value).resolve()
        except (OSError, RuntimeError):
            require(False, f"Cannot resolve {label}", "PATH_FORBIDDEN")
        require(any(path.is_relative_to(root) for root in roots),
                f"{label} lies outside configured roots", "PATH_FORBIDDEN")
        obj[field] = str(path)

    for field in ("path", "sourcePath", "dest", "outPath", "outputDir", "audioPath", "referencePath"):
        if field in bound:
            bind_path(bound, field)
    if isinstance(bound.get("render"), dict):
        bound["render"] = dict(bound["render"])
        for field in ("narrationPath", "bgmPath"):
            if field in bound["render"]:
                bind_path(bound["render"], field)
    if "videoPaths" in bound:
        paths = bound["videoPaths"]
        require(isinstance(paths, list) and 1 <= len(paths) <= MAX_REFERENCE_PATHS,
                f"videoPaths must contain 1–{MAX_REFERENCE_PATHS} paths")
        bound["videoPaths"] = list(paths)
        for index in range(len(paths)):
            bind_path(bound["videoPaths"], index, f"videoPaths[{index}]")
            validate_reference_suffix(bound["videoPaths"][index])
    if "referencePaths" in bound:
        paths = bound["referencePaths"]
        require(isinstance(paths, list) and 1 <= len(paths) <= MAX_REFERENCE_PATHS,
                f"referencePaths must contain 1–{MAX_REFERENCE_PATHS} paths")
        bound["referencePaths"] = list(paths)
        for index in range(len(paths)):
            bind_path(bound["referencePaths"], index, f"referencePaths[{index}]")
            validate_reference_suffix(bound["referencePaths"][index])
        require("referencePath" not in bound or bound["referencePath"] == bound["referencePaths"][0],
                "referencePath must match the first referencePaths entry")
    if "referencePath" in bound:
        validate_reference_suffix(bound["referencePath"])
    return bound
