import math
from pathlib import Path

from .errors import require

US = 1_000_000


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
