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


def subtitle_lines(text):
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
        lines = list(subtitle_lines(clause))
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
        left_known = left["timingSource"] != "durationWeighted"
        right_known = right["timingSource"] != "durationWeighted"
        if not (left_known or right_known):
            continue
        center = (left["end"] + right["start"]) / 2
        lo, hi = (bisect_left(midpoints, center + sign * .85 / speed) for sign in (-1, 1))
        plausible = []
        for a, b in gaps[lo:hi]:
            end_shift, start_shift = a - left["end"], b - right["start"]
            # Within a phrase, Whisper often ends early or starts late. Permit
            # more room to recover speech than to remove already anchored speech.
            # A long gap can begin at both ASR boundaries when Whisper
            # includes silence at a word edge. Trust the far side only if the
            # other anchor independently corroborates the near side.
            bridge_start = right_known and left_known and abs(end_shift) * speed <= .12 and (
                right["start"] <= a + .08 / speed and 0 < start_shift * speed <= .85)
            bridge_end = right_known and left_known and abs(start_shift) * speed <= .12 and (
                left["end"] >= b - .08 / speed and -.85 <= end_shift * speed < 0)
            if left_known and not (-.32 <= end_shift * speed <= .52 or bridge_end):
                continue
            if right_known and not (-.52 <= start_shift * speed <= .32 or bridge_start):
                continue
            if (a - left["start"] < min(.2, (left["end"] - left["start"]) * .6)
                    or right["end"] - b < min(.2, (right["end"] - right["start"]) * .6)):
                continue
            if ((not left_known and abs(end_shift) > 1 / speed)
                    or (not right_known and abs(start_shift) > 1 / speed)):
                continue
            cost = ((abs(end_shift) if left_known else 0) + (abs(start_shift) if right_known else 0))
            # Short internal stops should only beat a longer pause when their
            # timing evidence is substantially stronger.
            if bridge_start or bridge_end:
                cost = min(cost, abs(end_shift), abs(start_shift)) + .06 / speed
            cost -= .65 * min(.45 / speed, b - a)
            plausible.append((cost, a, b))
        if plausible:
            _, a, b = min(plausible)
            _set_edge(left, "end", a, 1 / speed)
            _set_edge(right, "start", b, 1 / speed)


def _set_edge(cue, key, value, max_shift):
    start = value if key == "start" else cue["start"]
    end = value if key == "end" else cue["end"]
    if .0005 < abs(cue[key] - value) <= max_shift and end - start >= .02:
        cue[key] = round(value, 6)
        cue.setdefault("acousticBoundaries", []).append(key)


def recover_boundaries(cues, intervals, partial, offset, speed, forced):
    """Recover a single weak cue between strong anchors using its aligned text and two pauses."""
    gaps = [(offset + a / speed, offset + b / speed) for a, b in intervals if a < b]
    gap_starts = [a for a, _ in gaps]
    recovered = 0
    for index in range(1, len(cues) - 1):
        left, cue, right = cues[index - 1:index + 2]
        if (index not in partial or cue["timingSource"] != "durationWeighted"
                or any(adjacent["timingSource"] == "durationWeighted" or adjacent.get("partialAnchor")
                       for adjacent in (left, right))):
            continue
        start, end, first, last = partial[index]
        # Compare the global monotonic match with the acoustic gaps. Allow a
        # small edge correction for uncertain ASR word boundaries.
        left_window = bisect_left(gap_starts, left["end"] - .55 / speed)
        right_window = bisect_left(gap_starts, end - .15 / speed)
        before = [(a, b) for a, b in gaps[left_window:bisect_left(gap_starts, left["end"] + .55 / speed)]
                  if -.65 <= (b - start) * speed <= .15 and b <= first + .15 / speed
                  and (a - left["start"]) >= .2 / speed]
        after = [(a, b) for a, b in gaps[right_window:bisect_left(gap_starts, end + .6 / speed)]
                 if abs(b - right["start"]) * speed <= .55 and a >= last - .15 / speed
                 and (right["end"] - b) >= .2 / speed]
        candidates = [(abs(b - start) + abs(c - end) +
                       .45 * (abs(a - left["end"]) + abs(d - right["start"])),
                       a, b, c, d)
                      for a, b in before for c, d in after if c - b >= .2 / speed]
        if not candidates:
            continue
        candidates.sort()
        _, a, b, c, d = candidates[0]
        # Repeated text still needs an unambiguous local acoustic window.
        if len(candidates) > 1 and candidates[1][0] - candidates[0][0] < .045 / speed:
            continue
        _set_edge(left, "end", a, .56 / speed)
        _set_edge(right, "start", d, .56 / speed)
        cue.update(start=round(b, 6), end=round(c, 6), confidence=.6, needsReview=True,
                   timingSource="forcedAsr" if forced else "asrAnchor", partialAnchor=True,
                   acousticBoundaries=["start", "end"])
        recovered += 1
    return recovered
