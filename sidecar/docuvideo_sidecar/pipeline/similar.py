"""Find YouTube reference candidates from local project media."""
import base64
from collections import Counter
from itertools import zip_longest
from math import ceil
from pathlib import Path
import re
from time import monotonic

from ..contracts import MAX_REFERENCE_PATHS, validate_reference_suffix
from ..errors import SidecarError, require
from ..lifecycle import task_scratch
from ..runner import check_cancel
from .ingest import (HAN, chinese_filter_summary, exclude_chinese_option,
                     min_duration_option, min_duration_summary, search_exclusions)
from .parallel import concurrency, ordered_analysis, representatives
from .providers import infer_with_cancel

THUMB_LIMIT = 512 * 1024
RERANK_BATCH_LIMIT = 4
TASK_TIMEOUT = 165
QUERY_TIMEOUT = 45
QUERY_RETRY_TIMEOUT = 25
RANK_TIMEOUT = 50
RANK_MIN_BATCH_TIMEOUT = 38
RANK_RESERVE = RANK_TIMEOUT + 15
THUMB_RESERVE = 12
RANK_BATCH_SIZE = 4
SHEET_TILE_EDGE = 192
SEED_WORKERS = 4
SEED_SAMPLE_TIMEOUT = 40
LOCAL_SAMPLE_TIMEOUT = 60
QUERY_FRAME_LIMIT = 4
RANK_SEED_LIMIT = 4
AUDIO_SEED_LIMIT = 6
AUDIO_SECONDS_LIMIT = 60
SKIPPABLE_SEED_ERRORS = {
    "BAD_REQUEST", "NOT_FOUND", "INVALID_MEDIA", "PROCESS_FAILED",
    "PROCESS_OUTPUT_LIMIT", "PROCESS_STALLED", "PROCESS_TIMEOUT",
}
QUERY_OPERATION = "similarQueries"
RANK_OPERATION = "similarRank"
WORDS = re.compile(r"[a-zA-Z]{3,}|[\u3400-\u9fff]{2,4}")
STOP_WORDS = set("about after also and are been but can could for from have here how into just like "
                 "more only really some than that the their them then there these they this those "
                 "through very want was were what when where which will with would you your".split())


class Deadline:
    def __init__(self, cancel, seconds):
        self.cancel = cancel
        self.end = monotonic() + seconds

    def is_set(self):
        return monotonic() >= self.end or (self.cancel is not None and self.cancel.is_set())


def valid_query(value):
    return (isinstance(value, str) and 0 < len(value.strip()) <= 200
            and all(char.isprintable() for char in value.strip()))


def unique_queries(values):
    unique = {}
    for value in values:
        unique.setdefault(value.strip().casefold(), value.strip())
    return list(unique.values())


def language_coverage(queries):
    return (any(HAN.search(q) for q in queries),
            any(not HAN.search(q) and re.search(r"[a-zA-Z]", q) for q in queries))


def valid_strings(values):
    if isinstance(values, str):
        values = [values]
    return unique_queries(value for value in values if valid_query(value)) if isinstance(values, list) else []


def english_query(value):
    return value.isascii() and bool(re.search(r"[a-zA-Z]", value))


def validated_analysis(result, exclude_chinese=False):
    queries = result.get("queries")
    if isinstance(queries, dict):
        queries = valid_strings(queries.get("zh")) + valid_strings(queries.get("en"))
    queries = valid_strings(queries)
    if exclude_chinese:
        queries = [q for q in queries if english_query(q)]
    require(bool(queries), "Model returned no usable queries", "INFERENCE_RESULT_INVALID")
    selected = queries[:6]
    if not exclude_chinese and not all(language_coverage(selected)) and all(language_coverage(queries)):
        missing_han = not language_coverage(selected)[0]
        selected[-1] = next(q for q in queries if bool(HAN.search(q)) == missing_han
                            and (missing_han or re.search(r"[a-zA-Z]", q)))
    analysis = {"queries": selected}
    topics = valid_strings(result.get("topics"))[:8]
    if topics:
        analysis["topics"] = topics
    style = result.get("visualStyleNotes")
    if valid_query(style):
        analysis["visualStyleNotes"] = style.strip()
    return analysis


def discovery_infer(model, operation, payload, timeout, cancel):
    attempt = Deadline(cancel, timeout)
    try:
        return infer_with_cancel(model, operation, payload, attempt)
    except SidecarError as exc:
        check_cancel(cancel)
        if exc.code == "CANCELLED" and attempt.is_set():
            raise SidecarError("INFERENCE_TIMEOUT", "Local discovery inference timed out") from exc
        raise


def discover_queries(model, primary, extra, notes, cancel, *, exclude_chinese=False):
    analysis = {}
    if exclude_chinese:
        remaining = cancel.end - monotonic() - RANK_RESERVE - THUMB_RESERVE
        require(remaining > 0, "No time left for visual query inference", "INFERENCE_TIMEOUT")
        return validated_analysis(discovery_infer(
            model, QUERY_OPERATION, {"frames": (primary + extra)[:QUERY_FRAME_LIMIT],
                                     "excludeChinese": True},
            min(QUERY_TIMEOUT, remaining), cancel), True)
    for retry, frames, timeout in ((False, (primary + extra)[:QUERY_FRAME_LIMIT], QUERY_TIMEOUT),
                                   (True, representatives(primary, 2), QUERY_RETRY_TIMEOUT)):
        try:
            remaining = cancel.end - monotonic() - 45
            require(remaining > 0, "No time left for visual query inference", "INFERENCE_TIMEOUT")
            result = validated_analysis(discovery_infer(
                model, QUERY_OPERATION, {"frames": frames, "retry": retry},
                min(timeout, remaining), cancel))
        except SidecarError as exc:
            if exc.code == "CANCELLED":
                raise
            notes.append(f"Visual query attempt {1 + retry} failed ({exc.code}): {exc}.")
            if not analysis and (retry or exc.code not in {
                "INFERENCE_TIMEOUT", "INFERENCE_UNAVAILABLE", "INFERENCE_RESULT_INVALID",
            }):
                raise
            continue
        queries = result["queries"]
        if analysis:
            queries = unique_queries([*analysis["queries"], *queries])
        analysis = validated_analysis(analysis | result | {"queries": queries})
        if all(language_coverage(analysis["queries"])):
            break
        if not retry:
            notes.append("Visual queries lacked Chinese or English; requested bilingual queries again.")
    if not all(language_coverage(analysis["queries"])):
        notes.append("Using available visual queries with partial language coverage.")
    return analysis


def validated_ranks(result, candidate_ids, seed_count):
    ranks = result.get("ranks")
    require(isinstance(ranks, list), "Model ranks must be an array", "INFERENCE_RESULT_INVALID")
    by_id = {}
    for row in ranks:
        if not isinstance(row, dict):
            continue
        identifier, score, reason, seed = (row.get(k) for k in ("id", "score", "reason", "seedIndex"))
        if (isinstance(identifier, str) and identifier in candidate_ids and identifier not in by_id
                and type(score) in (int, float) and 0 <= score <= 100
                and valid_query(reason) and type(seed) is int and 0 <= seed < seed_count):
            by_id[identifier] = (score, reason.strip(), seed)
    require(bool(by_id), "No valid ranks rows (id, score, reason, seedIndex)",
            "INFERENCE_RESULT_INVALID")
    return by_id


def model_frame(time, jpeg, seed_index):
    return {"time": time, "jpegBase64": base64.b64encode(jpeg).decode(), "seedIndex": seed_index}


def pixels(media, path, cancel):
    raw = media.ffmpeg([
        "-f", "mjpeg", "-max_pixels", "4194304", *media.local_input(path), "-an",
        "-vf", "scale=24:24", "-frames:v", "1", "-c:v", "rawvideo",
        "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
    ], timeout=4, max_output_bytes=24 * 24 * 3, cancel_event=cancel)
    require(len(raw) == 24 * 24 * 3, "Cannot decode JPEG evidence", "INVALID_MEDIA")
    return raw


def histogram(raw):
    counts = [0] * 64
    for red, green, blue in zip(raw[::3], raw[1::3], raw[2::3]):
        counts[(red >> 6) * 16 + (green >> 6) * 4 + (blue >> 6)] += 1
    return tuple(count / (len(raw) // 3) for count in counts)


def sample_seed(media, path, index, work, compact, cancel):
    check_cancel(cancel)
    file = Path(path)
    require(file.is_file(), "Reference must be a regular video file", "BAD_REQUEST")
    try:
        with file.open("rb") as stream:
            require(stream.read(1), "Reference is empty")
    except OSError as exc:
        raise SidecarError("BAD_REQUEST", "Reference video is unreadable") from exc
    info = media.probe(path, cancel, timeout=4)
    require(info["hasVideo"], "Reference must contain video", "BAD_REQUEST")
    duration = min(info["duration"], info["videoDuration"] or info["duration"])
    frames, colors = [], []
    ratios = (0.4, 0.0) if compact else (0.0, 0.4, 0.75)
    for number, ratio in enumerate(ratios):
        time = round(duration * ratio, 6)
        try:
            jpeg = media.jpeg_at(path, time, cancel, max_edge=256 if compact else 320, timeout=4)
            image = work / f"seed-{index}-{number}.jpg"
            image.write_bytes(jpeg)
            raw = pixels(media, image, cancel)
        except SidecarError as exc:
            can_retry = exc.code == "INVALID_MEDIA" and (number == 0 if compact else number > 0)
            if not can_retry:
                raise
            continue
        frames.append(model_frame(time, jpeg, index))
        colors.append(histogram(raw))
        if compact:
            break
    entry = {"path": path, "durationSec": info["duration"],
             "sampleFrames": [{"time": frame["time"]} for frame in frames]}
    return entry, frames, colors, info["hasAudio"]


def sample_seeds(media, paths, work, progress, cancel):
    deadline = Deadline(cancel, SEED_SAMPLE_TIMEOUT)
    compact = len(paths) > 5

    def analyze(item, stopped, advance):
        index, path = item
        budget = Deadline(stopped, max(0, deadline.end - monotonic()))
        try:
            seed = sample_seed(media, path, index, work, compact, budget)
        except SidecarError as exc:
            check_cancel(stopped)
            code = "PROCESS_TIMEOUT" if exc.code == "CANCELLED" and budget.is_set() else exc.code
            if code not in SKIPPABLE_SEED_ERRORS:
                raise
            outcome = None, {"path": path, "code": code}
        except OSError:
            outcome = None, {"path": path, "code": "BAD_REQUEST"}
        else:
            outcome = seed, None
        advance(1, "Sampling reference videos")
        return outcome

    outcomes = ordered_analysis(list(enumerate(paths)), SEED_WORKERS if compact else 1,
                                analyze, cancel_event=cancel,
                                report=lambda f, message: progress("analyze", 4 + 15 * f, message))
    seeds = [seed for seed, _ in outcomes if seed is not None]
    skipped = [error for _, error in outcomes if error is not None]
    if not seeds:
        raise SidecarError("BAD_REQUEST", "No usable reference videos", {"skippedSeeds": skipped})
    for index, (_, frames, _, _) in enumerate(seeds):
        for frame in frames:
            frame["seedIndex"] = index
    return seeds, skipped


# Common spoken connectors and pronouns split Han runs before counting substrings.
HAN_FILLERS = re.compile(
    r"这个|那个|一个|一种|这些|那些|然后|就是|所以|因为|但是|如果|还是|他们|我们|"
    r"你们|可以|现在|已经|没有|什么|怎么|这样|那样|一下|大家|今天|这里|的话|了吗|"
    r"[的了和在是也有把给着呢啊呀嘛哦都很要又就去来将被]"
)
HAN_RUN = re.compile(r"[\u3400-\u9fff]+")


def speech_terms(segments, *, exclude_chinese=False):
    text = "\n".join(segment["text"].casefold() for segment in segments)
    counts = Counter(word for word in re.findall(r"[a-z]{3,}", text) if word not in STOP_WORDS)
    positions = {}
    han_text = "" if exclude_chinese else HAN_FILLERS.sub(lambda match: " " * len(match[0]), text)
    for run in HAN_RUN.finditer(han_text):
        for length in (2, 3, 4):
            for position in range(run.start(), run.end() - length + 1):
                term = text[position:position + length]
                span = range(position, position + length)
                positions.setdefault(term, []).append(span)
                counts[term] += 1
    terms, used = [], set()
    for term, count in sorted(counts.items(), key=lambda item: (-item[1], -len(item[0]))):
        spans = positions.get(term)
        if count < 2 or (spans and sum(used.isdisjoint(span) for span in spans) < 2):
            continue
        terms.append(term)
        for span in spans or ():
            used.update(span)
        if len(terms) == 3:
            break
    return terms


def sample_speech(media, path, duration, audio, max_seconds, cancel):
    output = ["-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(audio)]
    if duration <= max_seconds:
        args = [*media.local_input(path), "-map", "0:a:0", "-t", str(max_seconds)]
    else:
        clip = max_seconds / 3
        args = []
        for ratio in (0.2, 0.5, 0.8):
            offset = round((duration - clip) * ratio, 3)
            args.extend(["-ss", str(offset), "-t", str(clip), *media.local_input(path)])
        args.extend(["-filter_complex", "[0:a:0][1:a:0][2:a:0]concat=n=3:v=0:a=1[speech]",
                     "-map", "[speech]"])
    media.ffmpeg([*args, *output], timeout=10, cancel_event=cancel)


def speech_queries(media, asr, seeds, work, notes, sample_elapsed, progress, cancel, *, exclude_chinese=False):
    audio_seeds = [(index, seed[0]) for index, seed in enumerate(seeds) if seed[3]]
    if not audio_seeds or not asr or not asr.ready():
        return []
    selected = representatives(audio_seeds, AUDIO_SEED_LIMIT)
    if len(selected) < len(audio_seeds):
        notes.append(f"Audio fallback selected {len(selected)} of {len(audio_seeds)} seeds with audio.")
    max_seconds = min(5 if len(seeds) > 5 else 20, AUDIO_SECONDS_LIMIT // len(selected))
    budget = Deadline(cancel, max(0, min(LOCAL_SAMPLE_TIMEOUT - sample_elapsed,
                                        cancel.end - monotonic() - (RANK_RESERVE + THUMB_RESERVE if exclude_chinese else 30))))
    queries = []
    for position, (index, entry) in enumerate(selected):
        check_cancel(cancel)
        audio = work / f"speech-{index}.wav"
        if budget.is_set():
            notes.append("Audio analysis reached its time budget.")
            break
        attempt = Deadline(budget, (budget.end - monotonic()) / (len(selected) - position))
        try:
            sample_speech(media, entry["path"], entry["durationSec"], audio, max_seconds, attempt)
            terms = speech_terms(asr.transcribe(audio, attempt), exclude_chinese=exclude_chinese)
            if terms:
                queries.append(" ".join(terms))
        except SidecarError as exc:
            check_cancel(cancel)
            code = "PROCESS_TIMEOUT" if exc.code == "CANCELLED" else exc.code
            notes.append(f"Seed {index + 1} audio analysis unavailable ({code}).")
        finally:
            audio.unlink(missing_ok=True)
        progress("analyze", 25 + 4 * (position + 1) / len(selected), "Analyzing sampled audio")
    return queries


def recall(ingest, queries, excluded, notes, progress, cancel, *, reserve=25, exclude_chinese=True,
           limit=10, min_duration=0):
    results, failures, matches, filtered, chinese_ids, short_ids = [], [], {}, set(), set(), set()
    for index, query in enumerate(queries):
        check_cancel(cancel)
        remaining = cancel.end - monotonic() - reserve
        if remaining <= 0:
            notes.append("YouTube search reached its time budget.")
            break
        try:
            response = ingest.search(query, max(10, limit), cancel_event=cancel, excluded=excluded,
                                     timeout=min(12, remaining), exclude_chinese=exclude_chinese,
                                     report_ids=True, min_duration_sec=min_duration)
            chinese_ids.update(response.get("excludedChineseIds", []))
            short_ids.update(response.get("excludedShortIds", []))
            batch = response["candidates"]
            filtered.update(response.get("excludedIds", []))
            results.append(batch)
            for candidate in batch:
                matches.setdefault(candidate["id"], []).append(query)
        except SidecarError as exc:
            if exc.code not in {"INGEST_RATE_LIMITED", "INGEST_NETWORK", "INGEST_UNAVAILABLE", "INGEST_FAILED"}:
                raise
            failures.append(exc)
            if exc.code == "INGEST_RATE_LIMITED":
                break
        progress("search", 30 + 30 * (index + 1) / len(queries), "Searching YouTube metadata")
    if failures and not results:
        raise failures[-1]
    if failures:
        notes.append("Partial YouTube search: " + ", ".join(sorted({exc.code for exc in failures})))
    require(bool(results), "No time left for YouTube search", "PROCESS_TIMEOUT")
    candidates = {}
    for row in zip_longest(*results):
        for candidate in row:
            if candidate is None:
                continue
            cid = candidate["id"]
            if min_duration:
                dur = candidate.get("durationSec")
                if type(dur) not in (int, float) or dur < min_duration:
                    short_ids.add(cid)
                    continue
            if cid in chinese_ids:
                continue
            if len(candidates) < 30:
                candidates.setdefault(cid, candidate)
    return ([candidate | {"matchedQueries": matches[key]} for key, candidate in candidates.items()
             if key not in chinese_ids], sorted(filtered), len(chinese_ids), len(short_ids))


def thumbnail(media, candidate_id, path, cancel):
    require(re.fullmatch(r"[A-Za-z0-9_-]{11}", candidate_id), "Invalid YouTube ID")
    jpeg = media.run([
        "curl", "-q", "--silent", "--show-error", "--fail", "--noproxy", "*", "--globoff",
        "--max-time", "4", "--max-filesize", str(THUMB_LIMIT), "--",
        f"https://i.ytimg.com/vi/{candidate_id}/hqdefault.jpg",
    ], timeout=5, max_output_bytes=THUMB_LIMIT, cancel_event=cancel)
    require(jpeg.startswith(b"\xff\xd8") and jpeg.endswith(b"\xff\xd9"),
            "Expected a YouTube JPEG thumbnail", "INVALID_MEDIA")
    path.write_bytes(jpeg)
    return jpeg, histogram(pixels(media, path, cancel))


def heuristic(candidate, colors, seeds, queries):
    def evidence(seed):
        entry, _, samples, _ = seed
        color = max(sum(min(a, b) for a, b in zip(colors, sample))
                    for sample in samples) if colors else 0.0
        duration = candidate["durationSec"]
        ratio = min(duration, entry["durationSec"]) / max(duration, entry["durationSec"]) if duration else 0.0
        return color, ratio

    index, (color, ratio) = max(enumerate(map(evidence, seeds)), key=lambda row: 24 * row[1][0] + 6 * row[1][1])
    hits = len(candidate["matchedQueries"])
    terms = {w for q in candidate["matchedQueries"] for w in WORDS.findall(q.casefold()) if w not in STOP_WORDS}
    title = (candidate["title"] or "").casefold()
    title_overlap = sum(t in title for t in terms) / max(1, len(terms))
    score = 24 * color + 6 * ratio + 10 * hits / len(queries) + 10 * title_overlap
    reason = (f"Matched {hits} search queries; title keyword overlap {title_overlap:.0%}; "
              f"duration ratio {ratio:.0%}." +
              (f" Thumbnail color overlap {color:.0%}." if colors else " Thumbnail unavailable."))
    return candidate | {"similarity": round(min(50, score)), "similarityReason": reason,
                        "seedIndex": index, "method": "heuristic", "confidence": "low"}


def candidate_sheet(media, batch, work, cancel):
    inputs, filters = [], []
    edge = SHEET_TILE_EDGE
    for index, (_, jpeg) in enumerate(batch):
        path = work / f"rank-tile-{index}.jpg"
        path.write_bytes(jpeg)
        inputs.extend(["-f", "mjpeg", "-max_pixels", "4194304", *media.local_input(path)])
        filters.append(f"[{index}:v]scale={edge}:{edge}:force_original_aspect_ratio=decrease,"
                       f"pad={edge}:{edge}:(ow-iw)/2:(oh-ih)/2,setsar=1[t{index}]")
    output = "t0"
    if len(batch) > 1:
        tiles = "".join(f"[t{i}]" for i in range(len(batch)))
        layout = "|".join(f"{i % 2 * edge}_{i // 2 * edge}" for i in range(len(batch)))
        filters.append(f"{tiles}xstack=inputs={len(batch)}:layout={layout}:fill=black[sheet]")
        output = "sheet"
    return media.ffmpeg([
        "-filter_complex_threads", "1", *inputs, "-filter_complex", ";".join(filters),
        "-map", f"[{output}]", "-frames:v", "1", "-c:v", "mjpeg",
        "-q:v", "4", "-f", "image2pipe", "pipe:1",
    ], timeout=2, max_output_bytes=THUMB_LIMIT, cancel_event=cancel)


def rank(media, candidates, queries, seeds, model, allow_fallback, work, notes, progress, cancel, limit):
    thumb_end = min(monotonic() + 30, cancel.end - (RANK_RESERVE if model else 1))

    def analyze(candidate, stopped, advance):
        jpeg, colors = None, None
        budget = Deadline(stopped, max(0, thumb_end - monotonic()))
        try:
            check_cancel(budget)
            jpeg, colors = thumbnail(media, candidate["id"], work / f"thumb-{candidate['id']}.jpg", budget)
        except SidecarError as exc:
            if exc.code == "CANCELLED":
                check_cancel(stopped)
        advance(1, "Comparing YouTube thumbnails")
        return heuristic(candidate, colors, seeds, queries), jpeg if colors else None

    rows = ordered_analysis(candidates, concurrency("DOCUVIDEO_SIMILAR_THUMB_CONCURRENCY", 2),
                            analyze, cancel_event=cancel,
                            report=lambda f, message: progress("rerank", 60 + 20 * f, message))
    rows.sort(key=lambda row: -row[0]["similarity"])
    missing = sum(jpeg is None for _, jpeg in rows)
    if missing:
        notes.append(f"Thumbnail unavailable for {missing} candidates; scores use available evidence.")
    if not model:
        return [candidate for candidate, _ in rows]

    references = representatives([frames[len(frames) // 2] for _, frames, *_ in seeds], RANK_SEED_LIMIT)
    batch_size = RANK_BATCH_SIZE
    if len(references) < len(seeds):
        notes.append(f"Visual reranking used {len(references)} representative seeds; "
                     "heuristic scores compared all sampled seeds.")
    eligible = [(candidate, jpeg) for candidate, jpeg in rows if jpeg is not None]
    shortlist = eligible[:min(batch_size * RERANK_BATCH_LIMIT, max(batch_size, limit * 2))]
    scored = {}
    failure = None
    if not shortlist:
        if rows and not allow_fallback:
            raise SidecarError("INGEST_UNAVAILABLE", "No candidate thumbnails available for visual ranking")
        return [candidate for candidate, _ in rows]
    for start in range(0, len(shortlist), batch_size):
        check_cancel(cancel)
        if cancel.end - monotonic() < 10:
            notes.append("Visual reranking reached its time budget; keeping completed scores.")
            break
        batch = shortlist[start:start + batch_size]
        metadata = [{"id": candidate["id"], "title": candidate["title"]} for candidate, _ in batch]
        try:
            sheet = candidate_sheet(media, batch, work, cancel)
            remaining = cancel.end - monotonic() - 1
            if remaining < 8:
                notes.append("Visual reranking reached its time budget; keeping completed scores.")
                break
            # A four-seed batch can take about 30 seconds. Avoid spending the
            # remaining budget on several deadlines too short for any to finish.
            batches_needed = max(1, ceil((min(len(shortlist), limit) - len(scored)) / batch_size))
            timeout = min(RANK_TIMEOUT, max(RANK_MIN_BATCH_TIMEOUT, remaining / batches_needed + 3),
                          remaining)
            result = discovery_infer(model, RANK_OPERATION, {
                "frames": references + [model_frame(0, sheet, 0)],
                "seedCount": len(references), "candidates": metadata, "candidateContactSheet": True,
            }, timeout, cancel)
            ranks = validated_ranks(result, {row["id"] for row in metadata}, len(references))
            scores = {identifier: (score, reason, references[seed]["seedIndex"])
                      for identifier, (score, reason, seed) in ranks.items()}
        except SidecarError as exc:
            if exc.code == "CANCELLED":
                raise
            failure = exc
            if exc.code == "INFERENCE_TIMEOUT":
                notes.append("Visual reranking batch timed out; keeping completed scores "
                             "and using heuristic scores for remaining candidates.")
            else:
                notes.append(f"Visual reranking attempt failed ({exc.code}): {exc}.")
            continue
        scored.update(scores)
        if len(scores) < len(batch):
            notes.append(f"Visual model returned usable ranks for {len(scores)} of {len(batch)} candidates.")
        progress("rerank", 80 + 18 * min(start + batch_size, len(shortlist)) / len(shortlist),
                 "Reranking with local visual model")
        if len(scored) >= limit:
            break
    if len(scored) < min(limit, len(rows)) and len(shortlist) < len(eligible):
        notes.append("Visual model shortlist capped; remaining candidates have heuristic evidence only.")
    if not scored and not allow_fallback:
        raise failure or SidecarError("INFERENCE_TIMEOUT", "Visual reranking reached its time budget")
    ranked = []
    for candidate, _ in rows:
        if candidate["id"] in scored:
            score, reason, seed = scored[candidate["id"]]
            ranked.append(candidate | {"similarity": round(score),
                                       "similarityReason": reason, "seedIndex": seed,
                                       "method": "vlm", "confidence": "medium"})
        elif allow_fallback:
            ranked.append(candidate)
    return ranked


def find_similar(media, ingest, payload, vlm, asr, progress, cancel):
    deadline = Deadline(cancel, TASK_TIMEOUT)
    try:
        return _find_similar(media, ingest, payload, vlm, asr, progress, deadline)
    except SidecarError as exc:
        if exc.code == "CANCELLED" and monotonic() >= deadline.end:
            check_cancel(cancel)
            raise SidecarError("PROCESS_TIMEOUT", "Similar video search timed out") from exc
        raise


def _find_similar(media, ingest, payload, vlm, asr, progress, cancel):
    paths = payload.get("referencePaths", [payload.get("referencePath")])
    require(isinstance(paths, list) and 1 <= len(paths) <= MAX_REFERENCE_PATHS
            and all(isinstance(p, str) and "\x00" not in p and Path(p).is_absolute() for p in paths)
            and ("referencePath" not in payload or payload["referencePath"] == paths[0]),
            f"Supply one referencePath or 1–{MAX_REFERENCE_PATHS} referencePaths")
    for path in paths:
        validate_reference_suffix(path)
    limit, supplied = payload.get("limit", 10), payload.get("queries", [])
    require(type(limit) is int and 1 <= limit <= 20, "limit must be an integer from 1 to 20")
    require(isinstance(supplied, list) and len(supplied) <= 8 and all(valid_query(q) for q in supplied),
            "queries must contain at most eight valid search queries")
    exclude_chinese = exclude_chinese_option(payload)
    min_duration = min_duration_option(payload)
    for key in ("useModel", "allowFallback"):
        require(key not in payload or type(payload[key]) is bool, f"{key} must be boolean")
    use_model, allow_fallback = payload.get("useModel", True), payload.get("allowFallback", True)
    require(use_model or allow_fallback, "useModel:false requires allowFallback:true")
    excluded = search_exclusions(payload)
    notes, timings = [], {}
    if exclude_chinese:
        original = supplied
        supplied = [q for q in supplied if english_query(q)]
        if len(supplied) < len(original):
            notes.append(f"Discarded {len(original) - len(supplied)} non-ASCII or non-English search queries.")
    start = monotonic()
    progress("analyze", 2, "Sampling reference videos")
    with task_scratch(media.config.work_dir) as directory:
        work = Path(directory)
        seeds, skipped = sample_seeds(media, paths, work, progress, cancel)
        sample_elapsed = monotonic() - start
        if skipped:
            notes.append(f"Skipped {len(skipped)} reference videos without usable samples.")
        analysis, model = {}, None
        if use_model:
            primary = representatives([frames[len(frames) // 2] for _, frames, *_ in seeds],
                                      QUERY_FRAME_LIMIT)
            extra = [frame for _, frames, *_ in seeds for frame in frames if frame not in primary]
            if len(primary) < len(seeds):
                notes.append(f"Visual query generation used {len(primary)} representative seeds.")
            progress("analyze", 20, "Generating visual search queries")
            try:
                analysis = discover_queries(vlm, primary, extra, notes, cancel,
                                            exclude_chinese=exclude_chinese)
            except SidecarError as exc:
                if exc.code == "CANCELLED" or not allow_fallback:
                    raise
                notes.append(f"Local visual query generation unavailable ({exc.code}): {exc}.")
            model = vlm
        if analysis:
            generated = analysis["queries"]
        else:
            progress("analyze", 25, "Preparing fallback search queries")
            generated = speech_queries(media, asr, seeds, work, notes, sample_elapsed, progress, cancel,
                                       exclude_chinese=exclude_chinese)
            if generated:
                notes.append("Fallback queries contain recurring terms from local audio samples.")
            elif supplied:
                notes.append("Fallback used caller-provided search queries; topic is unknown.")
            elif exclude_chinese:
                generated = ["documentary close up real world process",
                             "observational documentary practical demonstration",
                             "hands on work close up documentary"]
                notes.append("Fallback used general English visual search queries.")
            else:
                raise SidecarError("NEEDS_QUERIES",
                                   "No usable visual or speech keywords. Supply search queries.",
                                   {"notes": notes, "skippedSeeds": skipped})
        queries = unique_queries([*supplied, *generated])
        timings["analyze"] = round((monotonic() - start) * 1000)
        start = monotonic()
        progress("search", 30, "Searching YouTube metadata")
        candidates, filtered, chinese_count, short_count = recall(
            ingest, queries, excluded, notes, progress, cancel,
            reserve=RANK_RESERVE + THUMB_RESERVE if model else 25, exclude_chinese=exclude_chinese,
            limit=limit, min_duration=min_duration)
        notes.extend(chinese_filter_summary(chinese_count)["notes"])
        if min_duration:
            notes.extend(min_duration_summary(short_count, min_duration)["notes"])
        timings["search"] = round((monotonic() - start) * 1000)
        start = monotonic()
        progress("rerank", 60, "Comparing candidate evidence")
        ranked = rank(media, candidates, queries, seeds, model, allow_fallback, work, notes, progress, cancel, limit)
        timings["rerank"] = round((monotonic() - start) * 1000)
    check_cancel(cancel)
    ranked.sort(key=lambda candidate: (candidate["method"] != "vlm", -candidate["similarity"]))
    ranked = ranked[:limit]
    methods = {candidate["method"] for candidate in ranked}
    method = "mixed" if len(methods) > 1 else next(iter(methods), "heuristic")
    summaries = [seed[0] for seed in seeds]
    reference = {"durationSec": sum(seed["durationSec"] for seed in summaries),
                 "seedCount": len(summaries)}
    if len(summaries) == 1:
        reference["sampleFrames"] = summaries[0]["sampleFrames"]
    reference.update({key: analysis[key] for key in ("topics", "visualStyleNotes") if key in analysis})
    result = {"reference": reference, "seeds": summaries, "references": summaries, "skippedSeeds": skipped,
              "queries": queries, "candidates": ranked, "method": method,
              "usedFallback": not analysis or method != "vlm", "excludedChineseCount": chinese_count, "excludedShortCount": short_count if min_duration else 0,
              "minDurationSec": min_duration, "notes": notes, "timingsMs": timings}
    if excluded:
        result.update(excludedCount=len(filtered), excludedIds=filtered)
    return result
