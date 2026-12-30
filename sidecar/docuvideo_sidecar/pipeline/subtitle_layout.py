"""Split finalized copy and refine ASR timings with local acoustic evidence."""
from bisect import bisect_left
import re
import unicodedata

from ..errors import SidecarError

CLAUSE_BREAK = re.compile(r'(?:[。！？!?；;、]+|(?<!\d)[，,]+|[，,]+(?!\d)|\r?\n)[”’」』）】]*')
WORD = re.compile(r"[a-zA-Z0-9]+(?:[.,_-][a-zA-Z0-9]+)*|.", re.DOTALL)
LINE_WIDTH = 36  # Half-width columns, equivalent to 18 full-width Chinese characters.


def _width(text):
    return sum(0 if unicodedata.combining(c) or c in "\r\n" else
               2 if unicodedata.east_asian_width(c) in "FWA" else 1 for c in text)


def _lines(text):
    line = ""
    for match in WORD.finditer(text):
        token = match[0]
        if _width(token) > LINE_WIDTH:
            # Only split inside a token when the token cannot fit on an empty line.
            parts = list(token)
        else:
            parts = [token]
        for part in parts:
            if line and _width(line) + _width(part) > LINE_WIDTH:
                yield line
                line = ""
            line += part
    if line:
        yield line


def cue_texts(text):
    start = 0
    for end in [*(m.end() for m in CLAUSE_BREAK.finditer(text)), len(text)]:
        clause = text[start:end]
        if not any(char.isalnum() for char in clause):
            continue  # Retain standalone punctuation/space with the next cue.
        lines = list(_lines(clause))
        for i in range(0, len(lines), 2):
            chunk = lines[i:i + 2]
            yield "".join(chunk), len(chunk[0]) if len(chunk) == 2 else None
        start = end
    if start < len(text):
        yield text[start:], None


def silence_intervals(media, path, duration, cancel_event=None):
    try:
        data = media.ffmpeg([*media.local_input(path), "-map", "0:a:0", "-af",
                             "asetpts=PTS-STARTPTS,silencedetect=n=-40dB:d=0.085,"
                             "ametadata=mode=print:file=-", "-f", "null", "-"],
                            timeout=30, cancel_event=cancel_event)
    except SidecarError as exc:
        if exc.code == "CANCELLED":
            raise
        return []
    intervals, start = [], None
    for edge, value in re.findall(rb"lavfi\.silence_(start|end)=(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)", data):
        if edge == b"start":
            start = max(0, float(value))
        elif start is not None:
            intervals.append((start, min(duration, float(value))))
            start = None
    if start is not None:
        intervals.append((start, duration))
    return intervals


def refine_boundaries(cues, intervals, offset, duration, speed):
    if not cues or not intervals:
        return
    gaps = [(offset + a / speed, offset + b / speed) for a, b in intervals if a < b]
    if not gaps:
        return
    if gaps[0][0] == offset and cues[0]["timingSource"] != "durationWeighted":
        _set_edge(cues[0], "start", gaps[0][1], .55 / speed)
    if abs(gaps[-1][1] - (offset + duration)) < .002 and cues[-1]["timingSource"] != "durationWeighted":
        _set_edge(cues[-1], "end", gaps[-1][0], .55 / speed)

    midpoints = [(a + b) / 2 for a, b in gaps]
    for left, right in zip(cues, cues[1:]):
        if any(c["timingSource"] == "durationWeighted" for c in (left, right)):
            continue
        center = (left["end"] + right["start"]) / 2
        lo, hi = (bisect_left(midpoints, center + sign * .65 / speed) for sign in (-1, 1))
        plausible = []
        for a, b in gaps[lo:hi]:
            end_shift, start_shift = abs(left["end"] - a), abs(right["start"] - b)
            if (max(end_shift, start_shift) <= .45 / speed
                    and a - left["start"] >= min(.2, (left["end"] - left["start"]) * .6)
                    and right["end"] - b >= min(.2, (right["end"] - right["start"]) * .6)):
                plausible.append((end_shift + start_shift, a, b))
        if plausible:
            _, a, b = min(plausible)
            _set_edge(left, "end", a, .45 / speed)
            _set_edge(right, "start", b, .45 / speed)


def _set_edge(cue, key, value, max_shift):
    start = value if key == "start" else cue["start"]
    end = value if key == "end" else cue["end"]
    if .0005 < abs(cue[key] - value) <= max_shift and end - start >= .02:
        cue[key] = round(value, 6)
        cue.setdefault("acousticBoundaries", []).append(key)
