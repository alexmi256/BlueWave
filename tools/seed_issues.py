#!/usr/bin/env python3
"""Create/reconcile BlueWave labels, milestones, issues, bodies and sub-issue links.

Idempotent: keyed by issue title. Re-running after editing tools/plan.py updates bodies,
milestones and labels, and adds any missing issues/links. Prints a read-back verification
table at the end (issues per milestone, sub-issue counts, the key -> number map).

Usage:
    python3 tools/seed_issues.py [--repo OWNER/REPO]
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import plan  # noqa: E402

TOKEN = re.compile(r"\{\{([A-Za-z0-9_\-]+)\}\}")
ISSUE_MAP_FILE = HERE / "issue-map.json"


def find_gh() -> str:
    gh = shutil.which("gh")
    if gh:
        return gh
    for candidate in ("/usr/local/bin/gh", "/usr/bin/gh"):
        if os.path.exists(candidate):
            return candidate
    raise SystemExit("gh CLI not found on PATH; install gh or add its directory to PATH")


GH = find_gh()


def run_gh(args: list[str], *, check: bool = True, input_text: str | None = None,
           timeout: int = 180) -> subprocess.CompletedProcess:
    proc = subprocess.run(
        [GH, *args],
        input=input_text,
        text=True,
        capture_output=True,
        timeout=timeout,
    )
    if check and proc.returncode != 0:
        raise RuntimeError(
            f"gh {' '.join(args[:4])} ... failed ({proc.returncode}):\n"
            f"STDOUT: {proc.stdout}\nSTDERR: {proc.stderr}"
        )
    return proc


def run_gh_json(args: list[str], **kwargs):
    proc = run_gh(args, **kwargs)
    out = proc.stdout.strip()
    if not out:
        return []
    return json.loads(out)


def list_issues(repo: str) -> list[dict]:
    return run_gh_json([
        "issue", "list", "-R", repo, "--state", "all", "--limit", "1000",
        "--json", "number,title,body,milestone,labels,url",
    ])


def resolve(text: str, numbers: dict[str, int]) -> str:
    def repl(match: re.Match) -> str:
        key = match.group(1)
        if key not in numbers:
            raise KeyError(f"unresolved issue reference {{{{{key}}}}}")
        return f"#{numbers[key]}"
    return TOKEN.sub(repl, text)


def final_body(defn: dict, numbers: dict[str, int]) -> str:
    body = resolve(defn["body"], numbers).rstrip()
    if defn["key"] in plan.CHILD_BY_KEY:
        deps = defn.get("deps", [])
        line = ("Depends on " + ", ".join(f"#{numbers[d]}" for d in deps) + ".") if deps else "None."
        body += "\n\n## Dependencies\n\n" + line
    return body.rstrip() + "\n"


def ensure_labels(repo: str) -> None:
    for name, (color, desc) in plan.LABELS.items():
        run_gh([
            "label", "create", name, "-R", repo, "--color", color,
            "--description", desc, "--force",
        ])
    print(f"labels ensured: {len(plan.LABELS)}")


def ensure_milestones(repo: str) -> None:
    existing = run_gh_json([
        "api", "--paginate", "--slurp",
        f"repos/{repo}/milestones?state=all&per_page=100",
    ])
    milestones = [m for page in existing for m in page]
    by_title = {m["title"]: m for m in milestones}
    for key, title, desc in plan.MILESTONES:
        if title in by_title:
            cur = by_title[title]
            if (cur.get("description") or "") != desc:
                run_gh([
                    "api", "-X", "PATCH",
                    f"repos/{repo}/milestones/{cur['number']}",
                    "-f", f"description={desc}",
                ])
                print(f"milestone updated: {title}")
        else:
            run_gh([
                "api", "-X", "POST", f"repos/{repo}/milestones",
                "-f", f"title={title}", "-f", f"description={desc}", "-f", "state=open",
            ])
            print(f"milestone created: {title}")
    print(f"milestones ensured: {len(plan.MILESTONES)}")


def create_or_find(repo: str, defn: dict, existing_by_title: dict[str, dict],
                   tmpdir: Path) -> tuple[int, bool]:
    title = defn["title"]
    if title in existing_by_title:
        return existing_by_title[title]["number"], False

    draft = tmpdir / "draft.md"
    draft.write_text(
        "Seeding from `tools/plan.py` (body is written by `tools/seed_issues.py` in the same run).\n",
        encoding="utf-8",
    )
    args = [
        "issue", "create", "-R", repo,
        "--title", title,
        "--body-file", str(draft),
        "--milestone", plan.MILESTONE_BY_KEY[defn["milestone"]][0],
    ]
    for label in defn["labels"]:
        args += ["--label", label]
    proc = run_gh(args)
    url = (proc.stdout.strip().splitlines() or [""])[-1].strip()
    number = int(url.rstrip("/").rsplit("/", 1)[-1])
    print(f"created {defn['key']:>3} #{number}: {title}")
    return number, True


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default=f"{plan.OWNER}/{plan.REPO}")
    args = ap.parse_args()
    repo = args.repo

    run_gh(["repo", "view", repo, "--json", "nameWithOwner"], timeout=60)
    ensure_labels(repo)
    ensure_milestones(repo)

    fresh = list_issues(repo)
    existing_by_title = {i["title"]: i for i in fresh}
    numbers: dict[str, int] = {}
    created_flags: dict[str, bool] = {}
    with tempfile.TemporaryDirectory(prefix="bluewave-seed-") as tmp:
        tmpdir = Path(tmp)
        for defn in plan.all_issue_defs():
            number, created = create_or_find(repo, defn, existing_by_title, tmpdir)
            numbers[defn["key"]] = number
            created_flags[defn["key"]] = created

        # Reconcile labels/milestones for issues that already existed.
        label_updates = 0
        milestone_updates = 0
        for defn in plan.all_issue_defs():
            key, number = defn["key"], numbers[defn["key"]]
            if created_flags[key]:
                continue
            cur = existing_by_title[defn["title"]]
            cur_labels = {lab["name"] for lab in cur.get("labels", [])}
            want_labels = set(defn["labels"])
            missing = sorted(want_labels - cur_labels)
            cur_ms = (cur.get("milestone") or {}).get("title")
            want_ms = plan.MILESTONE_BY_KEY[defn["milestone"]][0]
            edit_args = ["issue", "edit", str(number), "-R", repo]
            if missing:
                edit_args += ["--add-label", ",".join(missing)]
                label_updates += 1
            if cur_ms != want_ms:
                edit_args += ["--milestone", want_ms]
                milestone_updates += 1
            if len(edit_args) > 5:
                run_gh(edit_args)

        # Finalize bodies (all issues, including new ones with draft bodies).
        body_updates = 0
        for defn in plan.all_issue_defs():
            key, number = defn["key"], numbers[defn["key"]]
            final = final_body(defn, numbers)
            cur_body = "" if created_flags[key] else (existing_by_title[defn["title"]].get("body") or "")
            if created_flags[key] or cur_body.rstrip() != final.rstrip():
                body_file = tmpdir / "body.md"
                body_file.write_text(final, encoding="utf-8")
                run_gh(["issue", "edit", str(number), "-R", repo, "--body-file", str(body_file)])
                if not created_flags[key]:
                    body_updates += 1

    # Sub-issue links: add missing, then verify the listing for every epic.
    links_added = 0
    expected_children: dict[str, list[int]] = {}
    for epic in plan.EPICS:
        epic_n = numbers[epic["key"]]
        expected = [numbers[k] for k in epic["children"]]
        expected_children[epic["key"]] = expected
        current = run_gh_json([
            "api", f"repos/{repo}/issues/{epic_n}/sub_issues?per_page=100",
        ])
        current_nums = {i["number"] for i in current}
        for child_n in expected:
            if child_n in current_nums:
                continue
            run_gh(["issue", "edit", str(epic_n), "-R", repo, "--add-sub-issue", str(child_n)])
            links_added += 1
        current = run_gh_json([
            "api", f"repos/{repo}/issues/{epic_n}/sub_issues?per_page=100",
        ])
        listed = {i["number"] for i in current}
        if listed != set(expected):
            raise SystemExit(
                f"sub-issue verification failed for {epic['key']} #{epic_n}: "
                f"expected {sorted(expected)}, listed {sorted(listed)}"
            )

    # Fresh read-back verification of titles/milestones and the issue map.
    fresh = list_issues(repo)
    fresh_by_title = {i["title"]: i for i in fresh}
    MILESTONE_ORDER = [k for k, _, _ in plan.MILESTONES]
    counts = {k: {"children": 0, "children_read": 0, "epics": 0} for k in MILESTONE_ORDER}
    for defn in plan.all_issue_defs():
        if defn["title"] not in fresh_by_title:
            raise SystemExit(f"missing from fresh issue list: {defn['title']}")
        got = fresh_by_title[defn["title"]]
        if got["number"] != numbers[defn["key"]]:
            raise SystemExit(f"number mismatch for {defn['key']}: {got['number']} != {numbers[defn['key']]}")
        ms_key = defn["milestone"]
        counts[ms_key]["children" if defn["key"] in plan.CHILD_BY_KEY else "epics"] += 1
        got_ms = (got.get("milestone") or {}).get("title")
        want_ms = plan.MILESTONE_BY_KEY[ms_key][0]
        if got_ms != want_ms:
            raise SystemExit(f"milestone mismatch for {defn['key']} #{numbers[defn['key']]}: {got_ms!r} != {want_ms!r}")
        if defn["key"] in plan.CHILD_BY_KEY:
            counts[ms_key]["children_read"] += 1

    ISSUE_MAP_FILE.write_text(json.dumps({
        "repo": repo,
        "issues": {
            d["key"]: {"number": numbers[d["key"]], "title": d["title"]}
            for d in plan.all_issue_defs()
        },
    }, indent=2) + "\n", encoding="utf-8")

    print(f"\nseeded: created={sum(created_flags.values())} existing={len(created_flags) - sum(created_flags.values())} "
          f"body_updates={body_updates} label_updates={label_updates} "
          f"milestone_updates={milestone_updates} sub_issue_links_added={links_added}")
    print("\nread-back verification (fresh gh issue list + sub_issues listing):")
    print(f"{'milestone':<6} {'children':>9} {'read':>5} {'epics':>6}")
    for k in MILESTONE_ORDER:
        c = counts[k]
        print(f"{k:<6} {c['children']:>9} {c['children_read']:>5} {c['epics']:>6}")
    print("\nepic sub-issue verification:")
    for epic in plan.EPICS:
        n = numbers[epic["key"]]
        listing = run_gh_json(["api", f"repos/{repo}/issues/{n}/sub_issues?per_page=100"])
        print(f"  {epic['key']} #{n}: {len(listing)} sub-issues -> {', '.join('#' + str(i['number']) for i in listing)}")
    print(f"\nissue map written to {ISSUE_MAP_FILE}")
    print(f"{'key':<5} {'issue':>6}  {'milestone':<6} title")
    for defn in plan.all_issue_defs():
        print(f"{defn['key']:<5} {'#' + str(numbers[defn['key']]):>6}  {defn['milestone']:<6} {defn['title']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
