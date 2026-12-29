"""One bounded attempt against a source with explicit acquisition approval."""
import argparse
import json
from pathlib import Path
from tempfile import mkdtemp

from docuvideo_sidecar.config import Config
from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.media.ffmpeg import Media
from docuvideo_sidecar.pipeline.ingest import Ingest, fingerprint
from docuvideo_sidecar.runner import ProcessRunner


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url")
    parser.add_argument("--evidence-ref", required=True)
    args = parser.parse_args()
    config = Config.from_env()
    config.work_dir.mkdir(parents=True, exist_ok=True)
    directory = Path(mkdtemp(prefix="yt-dlp-", dir=config.work_dir))
    evidence = {"commands": [], "progress": []}

    def run(argv, **options):
        if argv[0] == config.yt_dlp:
            evidence["commands"].append(argv)
        return ProcessRunner()(argv, **options)

    media = Media(config, runner=run)
    ingest = Ingest(media, timeout=25, attempts=1, max_bytes=12 * 1024 * 1024)
    rights = {"status": "CC", "evidenceRef": args.evidence_ref, "scopeApproved": True,
              "validNow": True, "platformPathApproved": True}
    try:
        evidence["metadata"] = ingest.parse_url(args.url)
        evidence["download"] = ingest.download(
            args.url, directory / "picture.mkv", lambda *event: evidence["progress"].append(event),
            rights=rights,
        )
        path = evidence["download"]["filePath"]
        evidence["publishedFingerprint"] = fingerprint(path)
        try:
            ingest.import_local(path, directory / "duplicate.mkv", rights=rights,
                                known_fingerprints=[evidence["publishedFingerprint"]])
        except SidecarError as exc:
            evidence["localDuplicateCode"] = exc.code
        assert evidence["localDuplicateCode"] == "DUPLICATE_ASSET"
        assert not evidence["download"]["metadata"]["hasAudio"]
    except SidecarError as exc:
        evidence["error"] = exc.as_dict()
        cause = exc.__cause__
        if getattr(cause, "stderr", ""):
            evidence["stderrLastLine"] = cause.stderr.strip().splitlines()[-1]
    finally:
        result = directory / "evidence.json"
        result.write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding="utf-8")
        print(result)
        print(json.dumps(evidence, ensure_ascii=False, indent=2))
    return int("error" in evidence)


if __name__ == "__main__":
    raise SystemExit(main())
