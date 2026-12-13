from backend import genres
from backend.routers.albums import _clean_subgenres


def test_main_genres_come_from_the_taxonomy():
    assert len(genres.GENRES) == 24 and "Easy Listening" not in genres.GENRES
    assert genres.GENRES[0] == "Ambient" and genres.GENRES[-1] == "Spoken Word"
    assert "Lounge" in genres.SUBGENRES and "Shoegaze" in genres.SUBGENRES


def test_old_and_catalog_genres_fold_onto_the_taxonomy():
    for raw, want in [("Hip-Hop", "Hip Hop"), ("Hip-Hop/Rap", "Hip Hop"), ("Disco", "Dance"),
                      ("Funk", "R&B"), ("Afrobeats", "Pop"), ("K-Pop", "Pop"), ("Indie Rock", "Rock")]:
        assert genres.taxonomy_genre(raw) == want, raw
    # Not in the taxonomy, or filed under more than one genre: left for the tagger.
    for raw in ("Latin", "Soundtrack", "Hardcore", "Alternative"):
        assert genres.taxonomy_genre(raw) is None, raw


def test_subgenres_take_the_taxonomy_spelling():
    assert genres.taxonomy_subgenre("musique concrete") == "Musique Concrète"
    assert genres.canonical_subgenre("abstract hip-hop") == "Abstract Hip Hop"
    assert genres.taxonomy_subgenre("Glitchy Weird Stuff") is None


def test_tagger_keeps_only_taxonomy_subgenres():
    got = _clean_subgenres(["Jazz Rap", "made-up rap", "hip hop", "Kendrick Lamar", "conscious hip hop", "G-Funk"],
                           "Hip Hop", "Kendrick Lamar")
    assert got == ["Jazz Rap", "Conscious Hip Hop", "G-Funk"]
