"""The canonical genre vocabulary, and the map that gets everything into it.

Genres reach Pressd from three places that never agreed on spelling: Claude's
tagger, which is handed GENRES and stays inside it; the AOTY scraper (since removed), which
returned whatever that site's tag happens to read ("Hip-Hop/Rap", "R&B/Soul");
and imported payloads, which carry whatever their source used. Only the tagger
was ever constrained, so one genre could land under several names and split its
own chart facet — "Hip-Hop" and "Hip-Hop/Rap" filtering to different boards.

Matching ignores case, spacing and punctuation, which resolves a whole class of
these for free: "Singer/Songwriter" and "Singer-Songwriter" reduce to the same
key, so only genuinely different wording needs an entry in SYNONYMS.

The genres and subgenres themselves are backend/genre_taxonomy.txt (Jack,
December 2026), the one source of truth: GENRES is its main genres, SUBGENRES
every name under them. Change the taxonomy there; add to SYNONYMS only for a
different spelling of a main genre.
"""
import re
import unicodedata
from pathlib import Path

_TAXONOMY = Path(__file__).with_name("genre_taxonomy.txt")
# Heads a branch of subgenres without being a genre an album can carry: its
# subgenres (Lounge, Exotica) may sit under any genre.
_BRANCH_ONLY = {"Easy Listening"}


def _load_taxonomy() -> dict[str, set[str]]:
    """Each top-level name with every name indented under it, in file order."""
    tree: dict[str, set[str]] = {}
    head = None
    for line in _TAXONOMY.read_text(encoding="utf-8").splitlines():
        name = line.strip()
        if not name or name.startswith("#"):
            continue
        if line[0].isspace():
            tree[head].add(name)
        else:
            head = name
            tree[head] = set()
    return tree


_TREE = _load_taxonomy()
# The tagger's vocabulary; backend.routers.albums prompts with the taxonomy itself.
GENRES = [g for g in _TREE if g not in _BRANCH_ONLY]
SUBGENRES = sorted({s for subs in _TREE.values() for s in subs})
# The tree as the tagger is shown it: the file without its comments.
TAXONOMY_TEXT = "\n".join(
    line for line in _TAXONOMY.read_text(encoding="utf-8").splitlines()
    if line.strip() and not line.lstrip().startswith("#")
)

# Different wording for a genre already in GENRES. Keys are written in their
# natural form and reduced the same way as everything else, so the spelling
# here is for readability, not matching.
#
# Deliberately excluded: "Alternative", "Indie Rock", "Hard Rock", "Punk",
# "Pop/Rock", "Dance". Those aren't alternate spellings of a canonical genre,
# they're narrower or adjacent ones — folding them into Rock or Electronic
# would be a reclassification, and a claim about the music rather than about
# the label. They pass through untouched.
SYNONYMS = {
    "Hip-Hop/Rap": "Hip Hop",
    "Rap/Hip Hop": "Hip Hop",
    "Rap": "Hip Hop",
    "R&B/Soul": "R&B",
    "RnB": "R&B",
    "Soul/R&B": "R&B",
    "Electronic/Dance": "Electronic",
    "Folk/Acoustic": "Folk",
    "Country/Folk": "Country",
    "Jazz/Blues": "Jazz",
}


def _key(value: str) -> str:
    """Case, accents, spacing and punctuation all dropped, so the many ways of
    writing one genre ("Musique Concrète", "musique concrete") collapse onto a
    single lookup key."""
    folded = "".join(c for c in unicodedata.normalize("NFKD", value) if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]", "", folded.lower())


_SUBGENRE_BY_KEY = {_key(s): s for s in SUBGENRES}

# A catalog genre that the taxonomy files under exactly one main genre is read
# as that genre ("Disco" is Dance, "Funk" is R&B, "K-Pop" is Pop). One filed
# under several ("Hardcore") stays as it is for the tagger to decide.
_homes: dict[str, set[str]] = {}
for _g in GENRES:
    for _s in _TREE[_g]:
        _homes.setdefault(_key(_s), set()).add(_g)
_CANONICAL_BY_KEY = {k: next(iter(h)) for k, h in _homes.items() if len(h) == 1}
_CANONICAL_BY_KEY.update({_key(k): v for k, v in SYNONYMS.items()})
_CANONICAL_BY_KEY.update({_key(g): g for g in GENRES})

# Words that qualify a genre rather than name one. "Alternative" is nothing on
# its own — it means something as alternative rock, alt-folk, alternative R&B —
# yet iTunes files whole albums under it: 97 of them by October 2026, beside
# Rock and Pop as if it were a third thing, which split those records off their
# genre's chart facet. So it is never stored as a genre: the album takes the
# genre it qualifies, and the qualifier lives on in a subgenre ("Alternative
# Rock"), the shape the library's subgenres already had.
QUALIFIERS = {"Alternative": "Alternative", "Alt": "Alternative"}
_QUALIFIER_BY_KEY = {_key(k): v for k, v in QUALIFIERS.items()}


def genre_qualifier(raw: str | None) -> str | None:
    """"Alternative" when `raw` is a qualifier on its own, else None."""
    return _QUALIFIER_BY_KEY.get(_key(raw)) if raw and raw.strip() else None


def canonical_genre(raw: str | None) -> str | None:
    """The canonical spelling of `raw`, or `raw` itself when it isn't something
    we recognise.

    Unrecognised genres pass through rather than becoming None: "Bollywood" and
    "Roots Reggae" are real tags with no canonical home yet, and dropping them
    would lose information to make a list look tidier. A bare qualifier
    ("Alternative") is the exception and becomes None — it isn't a genre, and
    the tagger is told about it instead (`genre_qualifier`).
    """
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned or genre_qualifier(cleaned):
        return None
    return _CANONICAL_BY_KEY.get(_key(cleaned), cleaned)


def taxonomy_genre(raw: str | None) -> str | None:
    """A main genre of the taxonomy, or None: what the tagger may store."""
    g = canonical_genre(raw)
    return g if g in GENRES else None


def taxonomy_subgenre(raw: str | None) -> str | None:
    """`raw` in the taxonomy's own spelling, or None when the taxonomy hasn't it."""
    return _SUBGENRE_BY_KEY.get(_key(raw)) if isinstance(raw, str) and raw.strip() else None


# ── Subgenres ────────────────────────────────────────────────────────────────
#
# Subgenres have no fixed vocabulary — they're whatever Claude or the old scraper
# returned — so there's no canonical list to map onto, only a canonical spelling.
# Casing and hyphenation drifted freely, and "indie rock" (88) and "Indie Rock"
# (19) counted as two different tags: enough to split a real favourite into two
# lesser ones in the profile's tag tally.
#
# So rather than mapping names, this imposes a shape — Title Case, with the
# things Title Case would ruin spelled out below. Applying it on every write
# means two spellings of one subgenre can't coexist again, which a one-off
# cleanup alone wouldn't have bought.

# Tokens that are not words and must survive capitalisation untouched.
_ACRONYMS = {"idm", "uk", "us", "edm", "dj", "mc", "nyc", "la"}

# Written one way, conventionally displayed another. Applied to the whole
# string after capitalisation, so they also fix tokens Title Case got wrong.
_PHRASE_FIXES = {
    "Rnb": "R&B",
    "Lo Fi": "Lo-Fi",
    "Trip Hop": "Trip-Hop",
    "Soundcloud": "SoundCloud",
    "Neo Soul": "Neo-Soul",
    "Post Punk": "Post-Punk",
    "Synth Pop": "Synth-Pop",
    "Dance Pop": "Dance-Pop",
    "Alt Country": "Alt-Country",
    "Post Rock": "Post-Rock",
    "Post Grunge": "Post-Grunge",
    "Avant Garde": "Avant-Garde",
    "Drum And Bass": "Drum and Bass",
}


def _capitalize_token(token: str) -> str:
    """One whitespace-separated token, capitalised without flattening things
    that carry meaning in their case: acronyms (IDM, UK) and names that are
    deliberately camel-cased (SoundCloud) are left exactly as they arrived."""
    letters = [c for c in token if c.isalpha()]
    if not letters:
        return token
    if token.lower().strip("&-") in _ACRONYMS or (len(letters) > 1 and all(c.isupper() for c in letters)):
        return token.upper() if token.islower() else token
    # Internal capital (SoundCloud, iTunes) — already deliberate, leave it.
    if any(c.isupper() for c in token[1:]):
        return token
    # Capitalise across hyphens too, so "post-punk" reads "Post-Punk".
    return "-".join(p[:1].upper() + p[1:] for p in token.split("-"))


def canonical_subgenre(raw: str | None, genre: str | None = None) -> str | None:
    """A subgenre in the house spelling: Title Case, hyphenated the way the
    genre vocabulary hyphenates, acronyms intact.

    A bare qualifier is tied to the album's genre ("Alternative" under Rock is
    "Alternative Rock"), or dropped when there is no genre to tie it to.
    """
    if raw is None:
        return None
    cleaned = " ".join(raw.split())
    if not cleaned:
        return None
    if (q := genre_qualifier(cleaned)):
        return f"{q} {genre}" if genre and not genre_qualifier(genre) else None
    if (named := taxonomy_subgenre(cleaned)):
        return named
    titled = " ".join(_capitalize_token(t) for t in cleaned.split(" "))
    for wrong, right in _PHRASE_FIXES.items():
        titled = re.sub(rf"\b{re.escape(wrong)}\b", right, titled)
    return titled
