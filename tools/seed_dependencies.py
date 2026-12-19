#!/usr/bin/env python3
"""Reconcile native GitHub `blocked_by` dependency edges from tools/plan.py, then verify.

Reads the existing edges first and only adds/removes the difference, so a second run is a
no-op. After reconciling, it re-reads every child issue's blocked_by list and fails non-zero
if any edge does not match plan.py.

Usage:
    python3 tools/seed_dependencies.py [--repo OWNER/REPO]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import plan  # noqa: E402
from seed_issues import run_gh, run_gh_json  # noqa: E402


def get_blockers(repo: str, number: int) -> list[int]:
    rows = run_gh_json([
        "api", f"repos/{repo}/issues/{number}/dependencies/blocked_by?per_page=100",
    ])
    return sorted(int(r["number"]) for r in rows)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default=f"{plan.OWNER}/{plan.REPO}")
    args = ap.parse_args()
    repo = args.repo

    # Index by title from GitHub (never trust a local file for what exists remotely).
    issues = run_gh_json([
        "issue", "list", "-R", repo, "--state", "all", "--limit", "1000",
        "--json", "number,title",
    ])
    by_title = {i["title"]: int(i["number"]) for i in issues}

    def num(key: str) -> int:
        title = plan.ALL_BY_KEY[key]["title"]
        if title not in by_title:
            raise SystemExit(f"issue for key {key} is not present on the remote: {title}")
        return by_title[title]

    added = 0
    removed = 0
    expected: dict[str, list[int]] = {}
    for child in plan.CHILDREN:
        key = child["key"]
        n = num(key)
        want = sorted({num(d) for d in child.get("deps", [])})
        expected[key] = want
        have = get_blockers(repo, n)
        missing = [b for b in want if b not in have]
        extra = [b for b in have if b not in want]
        if extra:
            print(f"warning: {key} #{n} has extra blocked_by edges {extra}; removing (plan.py is authoritative)")
            remove_args = ["issue", "edit", str(n), "-R", repo]
            for b in extra:
                remove_args += ["--remove-blocked-by", str(b)]
            run_gh(remove_args)
            removed += len(extra)
        if missing:
            add_args = ["issue", "edit", str(n), "-R", repo]
            for b in missing:
                add_args += ["--add-blocked-by", str(b)]
            run_gh(add_args)
            added += len(missing)

    # Verification pass: re-read every edge from GitHub.
    mismatches = []
    total = 0
    for child in plan.CHILDREN:
        key = child["key"]
        n = num(key)
        want = expected[key]
        have = get_blockers(repo, n)
        total += len(want)
        if have != want:
            mismatches.append((key, n, want, have))

    print(f"dependency edges: added={added} removed={removed} total_expected={total} "
          f"verified_ok={len(expected) - len(mismatches)}/{len(expected)}")
    if mismatches:
        for key, n, want, have in mismatches:
            print(f"MISMATCH {key} #{n}: expected blocked_by {want}, read {have}")
        return 1

    print("blocked_by read-back matches plan.py for every child issue:")
    for child in plan.CHILDREN:
        key = child["key"]
        n = num(key)
        have = get_blockers(repo, n)
        label = ", ".join(f"#{b}" for b in have) if have else "-"
        print(f"  {key:<4} #{n:<3} blocked_by: {label}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
