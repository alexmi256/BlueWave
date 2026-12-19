#!/usr/bin/env python3
"""Regenerate the issue map table in docs/04-delivery-plan.md from tools/issue-map.json.

Run after tools/seed_issues.py and tools/seed_dependencies.py. The table is built from the
issue numbers the seeder read back (not from memory), and rows are ordered by milestone then
by the order in plan.py. Nothing here talks to GitHub.

Usage:
    python3 tools/write_plan_table.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))

import plan  # noqa: E402

DOC = ROOT / "docs" / "04-delivery-plan.md"
MAP_FILE = HERE / "issue-map.json"
START = "<!-- ISSUE-TABLE-START -->"
END = "<!-- ISSUE-TABLE-END -->"


def link(owner_repo: str, number: int) -> str:
    return f"[#{number}](https://github.com/{owner_repo}/issues/{number})"


def main() -> int:
    data = json.loads(MAP_FILE.read_text(encoding="utf-8"))
    repo = data.get("repo", f"{plan.OWNER}/{plan.REPO}")
    issues = data["issues"]
    milestone_order = {k: i for i, (k, _, _) in enumerate(plan.MILESTONES)}

    rows = []
    children = sorted(
        enumerate(plan.CHILDREN),
        key=lambda pair: (milestone_order[pair[1]["milestone"]], pair[0]),
    )
    for _, child in children:
        key = child["key"]
        n = issues[key]["number"]
        deps = child.get("deps", [])
        deps_cell = ", ".join(link(repo, issues[d]["number"]) for d in deps) if deps else "—"
        rows.append(
            f"| {key} | {link(repo, n)} | {child['milestone']} | {deps_cell} | {child['title']} |"
        )
    for epic in plan.EPICS:
        key = epic["key"]
        n = issues[key]["number"]
        rows.append(
            f"| {key} | {link(repo, n)} | {epic['milestone']} | — | {epic['title']} |"
        )

    table = (
        "| Key | Issue | Milestone | Depends on | Title |\n"
        "|---|---|---|---|---|\n"
        + "\n".join(rows)
    )
    text = DOC.read_text(encoding="utf-8")
    if START not in text or END not in text:
        raise SystemExit("issue-table markers not found in docs/04-delivery-plan.md")
    head, rest = text.split(START, 1)
    _, tail = rest.split(END, 1)
    DOC.write_text(head + START + "\n" + table + "\n" + END + tail, encoding="utf-8")
    print(f"wrote {len(rows)} rows into {DOC}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
