# CLAUDE.md — dvf_explorer

Agent instructions for the dvf_explorer project. Monorepo root `CLAUDE.md` (when developed inside the parent monorepo) rules (critical rules, orchestration, backlog format) apply on top of this file.

## Commands

```bash
make run     # CLI help
make test    # DVF tests (tests/ only)
```

Both use `.venv/bin/python` when it exists, else `python3` (override with
`make test PYTHON=...`). That interpreter needs `requirements.txt` and
`pytest`, which the file does not list. Do not run a bare `pytest`: from this
directory it also collects `dpe/tests`, whose `tests` package name clashes with
the DVF one: all the DVF test files then fail to import.

`make test` leaves out `dpe/` on purpose: it needs `dpe/requirements.txt`
(GeoAlchemy2 and others), installed in a separate environment. Run its tests
from `dpe/` as `dpe/README.md` describes.

## Backlog

`docs/roadmap.md`

## DPE ownership

The former data-web-framework DPE prototype now lives in `dpe/` as the isolated
`dpe_pilot` package. Read `dpe/AGENTS.md`, `dpe/README.md` and
`docs/dpe_backlog.md` for DPE work. The old generic framework is archived in the
parent workspace; do not develop DPE there. No DPE startup/import/schema change
is wired into the production DVF CLI, weekly workflow or public fronts.
