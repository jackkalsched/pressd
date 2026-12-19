"""The share cards' contrast reads a cover in three bands, top to bottom."""
from io import BytesIO

from PIL import Image

from backend.routers.util import cover_tone


def _png(top: tuple, bottom: tuple) -> bytes:
    img = Image.new("RGB", (100, 100), top)
    img.paste(bottom, (0, 50, 100, 100))
    buf = BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def test_bands_follow_the_cover_top_to_bottom():
    tone = cover_tone(_png((255, 255, 255), (0, 0, 0)))
    header, middle, tracks = tone["bands"]
    assert header == [255, 255, 255]
    assert tracks[0] < 60  # the tracklist band sits over the dark half
    assert tone["std"] > 0.3


def test_flat_cover_is_not_busy():
    tone = cover_tone(_png((120, 160, 200), (120, 160, 200)))
    assert tone["std"] == 0
    assert all(b == [120, 160, 200] for b in tone["bands"])
