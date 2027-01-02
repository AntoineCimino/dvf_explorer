---
name: verify
description: Use after any change in immo/dvf_explorer, before declaring work done, to check it end to end (tests, pipeline on a fixture, web UI served locally), not only unit tests.
---
# Verify DVF Explorer

Run from `immo/dvf_explorer`. Always run 1, then by change: backend/pipeline/exports: 2 and 3 with the fixture; `fronts/web`: 3 with local data; data/audit: 2; source discovery (`datagouv.py`): 4.
## 1. Tests
- `make test`: all pass (106 on 2027-01-02). It uses `.venv/bin/python` and runs `tests/` only. Do not run a bare `pytest`: wrong interpreter and it also collects `dpe/`, collection errors.
- Web: `(cd fronts/web && npm test && npx tsc --noEmit)`: `fail 0`, no type error.
## 2. Pipeline on a fixture (ingest twice, compare, audit, export; temp dir only)
```bash
export V=$(mktemp -d)
.venv/bin/python - <<'EOF'
import csv, os; from pathlib import Path
from tests.test_pipeline import write_source
from src.main import main; from src.exports import generate_year_exports
t = Path(os.environ["V"]); src = t / "valeursfoncieres-2024.txt"
where = ["--registry", str(t/"reg.csv"), "--parquet", str(t/"parquet")]
for price in ("100000,00", "125000,00"):
    write_source(src, price); assert main(["ingest", str(src), "--origin", "datagouv", "--history", str(t/"history"), *where]) == 0
assert main(["audit", str(src), "--year", "2024", "--version", "2", "--manifest", str(t/"none"), *where]) == 0
row = list(csv.DictReader((t/"reg.csv").open()))[-1]
generate_year_exports(t/"parquet", t/"exports", year=2024, version=2, source_name=row["name"], source_sha256=row["sha256"])
EOF
.venv/bin/python -m src.main view --parquet "$V/parquet"; echo "V=$V"
```
Expected: `'modified': 1`, audit `"result": "pass"`, last count `1`. Keep `$V` for 3, then `rm -rf "$V"`.
## 3. Web UI end to end (build to a temp dir, serve data, drive Chromium)
Default: local `exports/` (real data, read only), place `33063` (Bordeaux). After an export change, local `exports/` is stale: use `SRC=$V/exports PLACE=75056 NAME=Paris`, in the same shell as 2 or with `V` set.
```bash
T=$(mktemp -d); export T SRC=${SRC:-exports} PLACE=${PLACE:-33063} NAME=${NAME:-Bordeaux}
(cd fronts/web && npx vite build --outDir "$T/www/dvf" --emptyOutDir | tail -1)
.venv/bin/python - <<'EOF'
import json, os, shutil; from pathlib import Path
from src.places import write_place_files
src, out = Path(os.environ["SRC"]).resolve(), Path(os.environ["T"]) / "www/dvf/data"
out.mkdir(parents=True)
for d in ("details", "geography"): (out / d).symlink_to(src / d)
for d in ("kpis", "search"): shutil.copytree(src / d, out / d)
m = json.loads((src / "manifest.json").read_text())
write_place_files(m, out, lambda rel: out / rel)
(out / "manifest.json").write_text(json.dumps(m))
EOF
python3 -m http.server 8765 -b 127.0.0.1 -d "$T/www" >"$T/http.log" 2>&1 & S=$!; sleep 1; kill -0 $S  # fails if 8765 is taken
curl -s http://127.0.0.1:8765/dvf/ | grep -o "<title>.*</title>"
timeout 200 .venv/bin/python - <<'EOF'
import os; from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/chromium"); g = b.new_page(); errors = []
    g.on("pageerror", lambda e: errors.append(str(e)))
    g.on("console", lambda m: m.type == "error" and errors.append(m.text))
    g.goto("http://127.0.0.1:8765/dvf/?tab=details&searched=1&place=" + os.environ["PLACE"])
    g.locator(".sale-row[data-sale]").first.wait_for(timeout=120000)
    n = g.locator("[data-result-count]").first.get_attribute("data-result-count")
    print("h1", g.locator("h1").inner_text(), "sales", n, "rows", g.locator(".sale-row[data-sale]").count(), "errors", errors)
    assert g.locator("h1").inner_text() == os.environ["NAME"] and int(n) > 0 and not errors
    b.close()
EOF
echo "exit=$?"; kill $S; rm -rf "$T"
```
Expected: title `DVF Explorer, les ventes immobilières en France`, `h1 Bordeaux sales 32970 rows 50 errors []` (count follows local data), `exit=0`.
The block stops the server itself. Visual changes: run it without `kill $S; rm -rf "$T"`, open the same URL with the Claude in Chrome extension if connected: commune title, sales list, map and the "Indicateurs" tab must show, console clean; then run `kill $S; rm -rf "$T"`. The production CSP is not applied locally.
## 4. Source discovery (one live metadata request, writes nothing)
`.venv/bin/python -m src.main sync --dry-run`: `Discovered N DVF publications` and one line per file.
## Never during verification
- `sync` or `sync-geography` without `--dry-run`, `weekly`, `import-archive`, `rebuild-*`, `restore`: downloads, writes or publishes.
- Set or print `DVF_SITE_URL`, `DVF_UPLOAD_TOKEN`, `.env` or any secret.
- Write to `parquet/`, `exports/`, `data/`, `source_files.csv`; send e-mail; deploy to the VPS or publish pages.
- Not covered here: `dpe/` (needs its own environment and database), `fronts/chatgpt_site`, Docker image.
