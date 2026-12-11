# SPDX-License-Identifier: AGPL-3.0-or-later
"""Add the positions of other builds to a dataset, keeping every position it already has.

    .venv/bin/python tools/merge_dataset.py --base web/data/positions.json --add low.json high.json --out web/data/positions.json

The base comes first and its positions are copied unchanged, so the ids in people's saved history stay valid. A build is
refused unless its numbers mean the same as the base's: engine and node budget, Maia model and rating anchors, tag
thresholds. A position that is already there (same id) is skipped. What is only true of one build (where its games came
from, how they were sampled, the command) goes into `meta.provenance.parts`, one entry per build.

Run tools/make_first.py afterwards.
"""
import argparse
import json
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]

from dataset_checks import check_dataset  # noqa: E402
from pipeline.build_dataset import write_dataset  # noqa: E402

PER_BUILD = ("seed", "n_strata", "workers", "sampling")  # keys of meta
PER_BUILD_PROVENANCE = ("source", "sampling", "tools", "command")  # keys of meta.provenance


class Mismatch(Exception):
    pass


def comparable(meta: dict) -> dict:
    """What two builds must share for their positions to be scored and shown the same way."""
    prov = meta.get("provenance") or {}
    anchors = prov.get("maia_anchors") or {}
    return {
        "engine": meta.get("engine"),
        "node budget": meta.get("nodes"),
        "Maia model": (meta.get("maia"), (prov.get("maia") or {}).get("checkpoint_sha256")),
        "rating anchors": (anchors.get("ratings"), anchors.get("min_probability")),
        "tag thresholds": meta.get("thresholds"),
        "win % scale": meta.get("win_pct_scale"),
        "clock filter": meta.get("min_clock_seconds"),
        "demo flag": meta.get("demo"),
        "player names": prov.get("players_stored"),
    }


def parts_of(data: dict) -> list[dict]:
    """The builds a dataset is made of; a file straight from the builder is one."""
    meta = data["meta"]
    prov = meta.get("provenance") or {}
    if "parts" in prov:
        return list(prov["parts"])
    return [{"built": meta.get("built"), "added": len(data["positions"]), **{k: prov.get(k) for k in PER_BUILD_PROVENANCE}}]


def merge(base: dict, adds: list[dict], now: str) -> dict:
    want = comparable(base["meta"])
    positions = list(base["positions"])
    have = {p["id"] for p in positions}
    parts = parts_of(base)
    for data in adds:
        got = comparable(data["meta"])
        differ = [name for name in want if got[name] != want[name]]
        if differ:
            raise Mismatch(f"{data['meta'].get('source')} differs from the base in: {', '.join(differ)}")
        before = len(positions)
        for p in data["positions"]:
            if p["id"] not in have:
                have.add(p["id"])
                positions.append(p)
        parts.append({**parts_of(data)[0], "added": len(positions) - before})

    meta = {k: v for k, v in base["meta"].items() if k not in PER_BUILD}
    prov = {k: v for k, v in base["meta"]["provenance"].items() if k not in PER_BUILD_PROVENANCE}
    meta.update(
        built=now,
        source=", ".join(dict.fromkeys(part["source"]["file"] for part in parts)),
        provenance={**prov, "parts": parts},
        counts=dict(Counter(p["phase"] for p in positions)),
    )
    return {"schema": base["schema"], "meta": meta, "positions": positions}


def _load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--base", required=True, type=Path)
    ap.add_argument("--add", required=True, nargs="+", type=Path)
    ap.add_argument("--out", required=True, type=Path)
    args = ap.parse_args(argv)
    base = _load(args.base)
    try:
        merged = merge(base, [_load(p) for p in args.add], datetime.now(timezone.utc).isoformat(timespec="seconds"))
    except Mismatch as e:
        print(f"not merged: {e}", file=sys.stderr)
        return 1
    draft = args.out.with_name(args.out.name + ".new")  # --out may be --base: replace it only once the result checks out
    try:
        write_dataset(draft, merged["positions"], merged["meta"])
        check_dataset(_load(draft))
        draft.replace(args.out)
    finally:
        draft.unlink(missing_ok=True)
    old, total = len(base["positions"]), len(merged["positions"])
    print(f"{old} + {total - old} = {total} positions in {args.out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
