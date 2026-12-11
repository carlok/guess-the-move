# SPDX-License-Identifier: AGPL-3.0-or-later
"""tools/merge_dataset.py: adding positions to a dataset never loses or changes one it already had."""

import json
import sys
from collections import Counter
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import merge_dataset as M  # noqa: E402
from dataset_checks import check_dataset  # noqa: E402

P = json.loads((ROOT / "web" / "data" / "positions.json").read_text(encoding="utf-8"))["positions"][:6]  # real, valid ones
NOW, LATER = "2026-12-10T10:00:00+00:00", "2026-12-11T10:00:00+00:00"


def build(positions, source="a.pgn.zst", **sampling):
    """What the builder writes, cut down to the fields that matter here."""
    meta = {
        "engine": "Stockfish 19", "nodes": 400000, "maia": "maia3-23m", "built": "2026-11-03T15:57:07+00:00", "source": source,
        "demo": False, "seed": 1, "min_clock_seconds": 30.0, "stratified": True, "n_strata": 3, "workers": 6,
        "sampling": {"games_read": 10}, "thresholds": {"mistake_drop": 10.0}, "win_pct_scale": "lichess",
        "provenance": {
            "engine": {"name": "Stockfish 19"}, "maia": {"model": "maia3-23m", "checkpoint_sha256": "abc"},
            "maia_anchors": {"ratings": [1000, 1300, 1600, 1900, 2200], "min_probability": 0.003},
            "source": {"file": source}, "sampling": {"min_elo": 1200, **sampling}, "players_stored": False,
            "tools": {"python": "3.11"}, "command": ["--pgn", source],
        },
        "counts": dict(Counter(p["phase"] for p in positions)),
    }
    return {"schema": 1, "meta": meta, "positions": [dict(p) for p in positions]}


def ids(data):
    return [p["id"] for p in data["positions"]]


def test_the_base_is_kept_as_it_is_and_the_new_positions_follow():
    out = M.merge(build(P[:3]), [build(P[3:5], "b.pgn.zst")], NOW)
    assert out["positions"] == P[:5]
    assert out["meta"]["counts"] == dict(Counter(p["phase"] for p in P[:5]))
    check_dataset(out)


def test_a_position_already_there_is_not_added_again_and_the_older_copy_wins():
    again = {**P[0], "tags": ["changed"]}
    out = M.merge(build(P[:3]), [build([again, P[3], P[3]]), build([P[3], P[4]])], NOW)
    assert ids(out) == [p["id"] for p in P[:5]]
    assert out["positions"][0] == P[0]
    assert [part["added"] for part in out["meta"]["provenance"]["parts"]] == [3, 1, 1]


@pytest.mark.parametrize("path, value, named", [
    (("engine",), "Stockfish 18", "engine"),
    (("nodes",), 1000, "node budget"),
    (("maia",), "maia3-5m", "Maia model"),
    (("provenance", "maia", "checkpoint_sha256"), "zzz", "Maia model"),
    (("provenance", "maia_anchors", "ratings"), [1100, 1500], "rating anchors"),
    (("provenance", "maia_anchors"), None, "rating anchors"),
    (("thresholds",), {"mistake_drop": 5.0}, "tag thresholds"),
    (("win_pct_scale",), "other", "win % scale"),
    (("min_clock_seconds",), None, "clock filter"),
    (("demo",), True, "demo flag"),
    (("provenance", "players_stored"), True, "player names"),
])
def test_a_build_whose_numbers_mean_something_else_is_refused(path, value, named):
    other = build(P[3:5], "b.pgn.zst")
    at = other["meta"]
    for key in path[:-1]:
        at = at[key]
    at[path[-1]] = value
    with pytest.raises(M.Mismatch, match=named):
        M.merge(build(P[:3]), [other], NOW)


def test_what_is_true_of_one_build_only_is_recorded_per_build():
    base = build(P[:3])
    base["meta"]["provenance"]["maia_anchors"]["added_by"] = "tools/add_anchors.py"
    meta = M.merge(base, [build(P[3:5], "b.pgn.zst", min_elo=2001)], NOW)["meta"]
    assert meta["built"] == NOW and meta["source"] == "a.pgn.zst, b.pgn.zst"
    first, second = meta["provenance"]["parts"]
    assert (first["source"]["file"], first["sampling"]["min_elo"], first["added"]) == ("a.pgn.zst", 1200, 3)
    assert (second["source"]["file"], second["sampling"]["min_elo"], second["added"]) == ("b.pgn.zst", 2001, 2)
    assert second["command"] == ["--pgn", "b.pgn.zst"] and second["built"] == "2026-11-03T15:57:07+00:00"
    assert meta["provenance"]["maia_anchors"]["added_by"] == "tools/add_anchors.py"
    assert not {"sampling", "seed", "workers", "n_strata"} & set(meta), "these described the first build only"
    assert not {"sampling", "source", "command", "tools"} & set(meta["provenance"])


def test_merging_again_keeps_the_earlier_record_and_names_each_source_once():
    once = M.merge(build(P[:2]), [build(P[2:3], "b.pgn.zst")], NOW)
    twice = M.merge(once, [build(P[3:4], "b.pgn.zst")], LATER)
    assert [p["source"]["file"] for p in twice["meta"]["provenance"]["parts"]] == ["a.pgn.zst", "b.pgn.zst", "b.pgn.zst"]
    assert twice["meta"]["source"] == "a.pgn.zst, b.pgn.zst" and len(twice["positions"]) == 4


def write(folder, name, data):
    path = folder / name
    path.write_text(json.dumps(data), encoding="utf-8")
    return str(path)


def test_the_command_writes_a_file_that_passes_the_dataset_checks(tmp_path, capsys):
    out = tmp_path / "out.json"
    args = ["--base", write(tmp_path, "base.json", build(P[:3])), "--add", write(tmp_path, "b.json", build(P[3:4])),
            write(tmp_path, "c.json", build(P[4:6])), "--out", str(out)]
    assert M.main(args) == 0
    data = json.loads(out.read_text(encoding="utf-8"))
    check_dataset(data)
    assert ids(data) == [p["id"] for p in P]
    assert "3 + 3 = 6 positions" in capsys.readouterr().err


def test_nothing_is_written_when_a_build_does_not_fit(tmp_path, capsys):
    other = build(P[3:5])
    other["meta"]["nodes"] = 5
    out = tmp_path / "out.json"
    assert M.main(["--base", write(tmp_path, "base.json", build(P[:3])), "--add", write(tmp_path, "b.json", other), "--out", str(out)]) == 1
    assert not out.exists() and "node budget" in capsys.readouterr().err


def test_a_broken_position_leaves_the_old_file_in_place(tmp_path):
    base = write(tmp_path, "base.json", build(P[:3]))
    before = Path(base).read_bytes()
    broken = build([{**P[3], "real": "a1a1"}])
    with pytest.raises(AssertionError):
        M.main(["--base", base, "--add", write(tmp_path, "b.json", broken), "--out", base])
    assert Path(base).read_bytes() == before
    assert sorted(p.name for p in tmp_path.iterdir()) == ["b.json", "base.json"], "no half-written file left behind"
