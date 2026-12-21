# Weekly run receipt and summary

`python -m src.main weekly` writes one JSON receipt per run (default `<state-dir>/receipt.json`),
atomically, at the start (`running`) and at the end, including after a failure or an interruption.
It contains status codes and counts only: no path, URL, token or exception text.

```json
{"schema_version": 1, "job": "dvf-weekly-sync", "status": "ok", "error_code": null,
 "started_at": "...", "finished_at": "...", "duration_seconds": 1, "counters": {"years_checked": 6}}
```

- `status`: `running`, `ok`, `alert` (rows disappeared from the official source, or it returned to an older file) or `error`.
- `error_code`: `interrupted`, or `<stage>_failed` with the stage among `startup`, `discovery`,
  `manifest`, `disk`, `download`, `processing`, `upload`, `geography`.
- `years_checked` / `years_skipped` / `years_published`: a skipped year is already published.
- `files_downloaded`: source files really downloaded. Zero is normal in an unchanged week.
- `files_uploaded` / `files_skipped`: a skipped file is already served with identical content.
  Both stay accurate when an upload fails part-way.
- `rows_added` / `rows_changed` / `rows_removed`: summed over the years published by this run.
- `years_withdrawn`: the official file is an older version than the one served, which stays
  public. This raises `alert` every week until the source changes or the owner decides.
- `geography_published`: parcel-location publications uploaded.

## Consumers

- **VPS:** the `vps_ops` health probe validates the receipt and Dev Monitor renders it.
- **GitHub Actions (no longer scheduled):** `python -m src.run_summary <receipt.json>` prints the annotations below and
  always exits 0. `new_version=yes` means at least one year was published.

```
::notice title=run-summary::new_version=yes|no years_checked=N ... duration_seconds=N
::warning title=run-alert::<one-sentence reason>     (only for `alert`, `error` or a missing receipt)
```

Keys are stable; new keys may be appended.
