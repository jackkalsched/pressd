"""An album named as an extended or special version is an edition: its songs
are the same recordings as the standard's. A song's own "(Extended Version)"
stays an extended mix."""
from backend.trackkeys import recording_key


def test_extended_album_shares_recordings():
    plain = recording_key("Galaxy", None, ["JID"], "The Forever Story")
    assert recording_key("Galaxy", None, ["JID"], "The Forever Story (Extended Version)") == plain
    assert recording_key("Ride", None, ["Lana Del Rey"], "Born To Die – Paradise Edition (Special Version)") \
        == recording_key("Ride", None, ["Lana Del Rey"], "Born To Die")


def test_version_albums_still_apart():
    assert recording_key("Love Story", None, ["Taylor Swift"], "Fearless (Taylor's Version)") \
        != recording_key("Love Story", None, ["Taylor Swift"], "Fearless")
    assert recording_key("Song", None, ["X"], "Album (Live)") != recording_key("Song", None, ["X"], "Album")


def test_extended_song_is_a_mix():
    assert recording_key("Galaxy (Extended Version)", None, ["JID"], "Single") \
        != recording_key("Galaxy", None, ["JID"], "Single")
