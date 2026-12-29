import pytest

from docuvideo_sidecar.media.ffmpeg import Media


@pytest.fixture
def media():
    return Media()


@pytest.fixture
def source(media, tmp_path):
    path = tmp_path / "source.mp4"
    media.ffmpeg([
        "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
        "-t", "4", "-c:v", "libx264", "-c:a", "aac", str(path),
    ])
    return path


@pytest.fixture
def segments():
    return [
        {"id": "a", "srcIn": 0, "srcOut": 1, "status": "keep", "order": 1},
        {"id": "b", "srcIn": 1, "srcOut": 2, "status": "removed", "order": 2},
        {"id": "c", "srcIn": 2, "srcOut": 4, "status": "keep", "order": 3},
    ]


@pytest.fixture
def rights():
    return {"status": "OWNED", "scopeApproved": True, "validNow": True,
            "evidenceRef": "synthetic-fixture", "platformPathApproved": True}
