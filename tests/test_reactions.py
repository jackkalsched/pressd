from backend.reactions import REACTIONS, reaction_states


class _Rows:
    def __init__(self, rows):
        self._rows = rows

    def all(self):
        return self._rows


class _Session:
    def __init__(self, rows):
        self.rows, self.calls = rows, 0

    def execute(self, *_):
        self.calls += 1
        return _Rows(self.rows)


def test_chips_most_given_first_palette_breaks_ties():
    rows = [(1, "👀", 2, False), (1, "🔥", 2, True), (1, "😭", 5, False), (2, "🎧", 1, True)]
    out = reaction_states(_Session(rows), [1, 2], me=9)
    assert [c["emoji"] for c in out[1]] == ["😭", "🔥", "👀"]
    assert out[1][1] == {"emoji": "🔥", "count": 2, "mine": True}
    assert out[2] == [{"emoji": "🎧", "count": 1, "mine": True}]


def test_no_posts_no_query():
    s = _Session([])
    assert reaction_states(s, [None], me=1) == {}
    assert s.calls == 0


def test_palette_has_no_repeats():
    assert len(REACTIONS) == len(set(REACTIONS)) >= 12
