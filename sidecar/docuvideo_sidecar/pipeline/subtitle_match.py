"""Text and timing primitives for matching a finalized script to narration."""
from bisect import bisect_left
from collections import Counter
from functools import lru_cache
import math
import re
import unicodedata

from ..runner import check_cancel

DIGITS = "零一二三四五六七八九"
NUMBERS = re.compile(r"[0-9]+(?:[,.][0-9]+)*|[零〇一二两三四五六七八九十百千]+")
UNITS = {"十": 10, "百": 100, "千": 1000}


def _number(match):
    text = match[0].replace("〇", "零").replace("两", "二")
    if text[0].isascii():
        return text.replace(",", "").replace(".", "点")
    if not any(char in UNITS for char in text):
        return "".join(str(DIGITS.index(char)) for char in text)
    value, digit = 0, 0
    for char in text:
        if char in UNITS:
            value += (digit or 1) * UNITS[char]
            digit = 0
        else:
            digit = DIGITS.index(char)
    return str(value + digit)


def match_text(text):
    text = unicodedata.normalize("NFKC", text).casefold()
    text = NUMBERS.sub(_number, text)
    return "".join(char for char in text if char.isalnum())


@lru_cache(maxsize=4096)
def _pinyin(char):
    if not "\u3400" <= char <= "\u9fff":
        return frozenset()
    try:
        from pypinyin import Style, pinyin
    except ImportError:
        return frozenset()
    return frozenset(pinyin(char, style=Style.NORMAL, heteronym=True)[0])


def _checkpoints(left, right):
    """Find unique exact runs and choose an increasing chain of seed positions."""
    width = 6
    lhs = [left[i:i + width] for i in range(len(left) - width + 1)]
    rhs = [right[i:i + width] for i in range(len(right) - width + 1)]
    count = Counter(lhs)
    unique = {token for token, n in Counter(rhs).items() if n == 1}
    index = {token: j for j, token in enumerate(rhs) if token in unique}
    pairs, tails, links, ends = [], [], [], []
    for i, token in enumerate(lhs):
        if count[token] != 1 or token not in index:
            continue
        j = index[token]
        slot = bisect_left(tails, j)
        links.append(ends[slot - 1] if slot else -1)
        pairs.append((i + 1, j + 1))
        if slot == len(tails):
            tails.append(j)
            ends.append(len(pairs) - 1)
        else:
            tails[slot] = j
            ends[slot] = len(pairs) - 1
    chain = [(len(left), len(right))]
    k = ends[-1] if ends else -1
    while k >= 0:
        chain.append(pairs[k])
        k = links[k]
    return [(0, 0), *reversed(chain)]


def align_tokens(left, right, probabilities, cancel_event=None):
    """Banded edit alignment. Return script indices mapped to ASR indices and evidence."""
    if not left or not right:
        return {}
    # Keep pathological mismatches bounded and leave reviewable duration cues.
    if max(len(left), len(right)) > 50_000 or max(len(left), len(right)) > 8 * min(len(left), len(right)):
        return {}
    checkpoints = _checkpoints(left, right)
    left_sounds, right_sounds = list(map(_pinyin, left)), list(map(_pinyin, right))
    width = 48
    penalty = 1.0
    previous = [j * penalty for j in range(min(len(right), width) + 1)]
    previous_start = 0
    trace = [(0, bytearray(len(previous)))]
    checkpoint = 1
    for i, char in enumerate(left, 1):
        if i % 128 == 0:
            check_cancel(cancel_event)
        while checkpoints[checkpoint][0] < i:
            checkpoint += 1
        a, x = checkpoints[checkpoint - 1]
        b, y = checkpoints[checkpoint]
        center = x + (i - a) * (y - x) // (b - a)
        start = min(max(0, center - width), previous_start + len(previous) - 1)
        end = min(len(right), center + width)
        costs = []
        steps = bytearray()
        for j in range(start, end + 1):
            k = j - previous_start
            delete = previous[k] + penalty if 0 <= k < len(previous) else math.inf
            insert = costs[-1] + penalty if costs else math.inf
            diagonal = math.inf
            kind = 0
            if j and 0 <= k - 1 < len(previous):
                if char == right[j - 1]:
                    kind, cost = 3, 0.0
                elif left_sounds[i - 1] & right_sounds[j - 1]:
                    kind, cost = 4, .32
                else:
                    kind, cost = 5, 1.56
                diagonal = previous[k - 1] + cost + .15 * (1 - probabilities[j - 1])
                diagonal += .002 * abs(j - center)
            if diagonal <= min(delete, insert):
                step, value = kind, diagonal
            elif delete <= insert:
                step, value = 1, delete
            else:
                step, value = 2, insert
            steps.append(step)
            costs.append(value)
        trace.append((start, steps))
        previous, previous_start = costs, start
    mapping = {}
    i, j = len(left), len(right)
    while i and j:
        start, steps = trace[i]
        if not 0 <= j - start < len(steps):
            return {}
        step = steps[j - start]
        if step == 1:
            i -= 1
        elif step == 2:
            j -= 1
        elif step >= 3:
            mapping[i - 1] = (j - 1, step)
            i -= 1
            j -= 1
        else:
            return {}
    return mapping


def word_bounds(transcription, duration):
    words = []
    for segment in transcription:
        for word in segment.get("words") or [segment]:
            start, end = word["start"], word["end"]
            text = match_text(word["text"])
            prob = word.get("probability", .8)
            if text and 0 <= start < end and start < duration and math.isfinite(end) and math.isfinite(prob):
                words.append((start, min(duration, end), text, max(0, min(1, prob))))
    words.sort(key=lambda word: (word[0], -word[3], word[1]))
    chars, bounds, probabilities = [], [], []
    previous = None
    for start, end, text, prob in words:
        if previous and text == previous[2] and start < previous[1] and (
                start - previous[0] < .12 or end <= previous[1]):
            continue
        if bounds and start < bounds[-1][1]:
            start = bounds[-1][1]
        if end - start < .005:
            continue
        previous = (start, end, text)
        chars.extend(text)
        probabilities.extend([prob] * len(text))
        bounds.extend((start + (end - start) * i / len(text),
                       start + (end - start) * (i + 1) / len(text)) for i in range(len(text)))
    return "".join(chars), bounds, probabilities
