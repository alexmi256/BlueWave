# tools/

Planning and issue-graph tooling. Python 3 stdlib only; needs an authenticated `gh` CLI
(`gh auth status`). If `gh` is not on your PATH, add its directory to PATH first.

| File | Purpose |
|---|---|
| `plan.py` | Source of truth for labels, milestones, epics, child issues, bodies and dependencies. Bodies reference other issues as `{{KEY}}`; the `## Dependencies` section is generated from `deps`. |
| `seed_issues.py` | Ensures labels/milestones, creates missing issues, reconciles labels/milestones/bodies, links children as native sub-issues of their epic, writes `issue-map.json`, and prints a read-back verification table. Idempotent by issue title. |
| `seed_dependencies.py` | Reconciles native `blocked_by` edges from `plan.py` (`gh issue edit --add-blocked-by`), skipping existing edges, then re-reads every edge and exits non-zero on any mismatch. Idempotent. |
| `write_plan_table.py` | Regenerates the issue table inside `docs/04-delivery-plan.md` from `issue-map.json` and `plan.py` (no GitHub calls). Does not update the epic table in section 2 — edit that by hand if children change. |

Typical change flow:

```bash
python3 tools/seed_issues.py
python3 tools/seed_dependencies.py
python3 tools/write_plan_table.py
```

`issue-map.json` is generated and gitignored. Issue bodies live in `plan.py`; a body edit made only
on GitHub is overwritten the next time `seed_issues.py` runs. Titles are the idempotency key — do
not rename them on GitHub and in `plan.py` in different steps, or you will create a duplicate
issue (close the old one or rename on GitHub back first and reconcile).
