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

## Run ledger

The same run appends a `start` and an `end` line to `<state-dir>/runs.jsonl` (`--ledger` to change it), mode
0644, with the job id `dvf-explorer-weekly-sync@dvf_explorer`. Like the receipt it holds counts and fixed
sentences only. The `end` line has one entry per step declared in `jobs.yaml`, counted in yearly files of the
official source; a year already published counts as complete at every step.

| Step | Stage | What the code does |
| --- | --- | --- |
| `collect` | collect | list the yearly files, compare them with the published versions, check the disk, download the changed ones |
| `store` | bronze | parse a downloaded file to one Parquet per department and audit it against the source |
| `compare` | silver | record the rows added, changed or removed since the previous version |
| `publish` | gold | build the exports of the year and upload them, manifest last |
| `locations` | gold | parcel-location files: download, build the lookups, upload |

The step where a run stops is `error` (or `interrupted`); later steps are `skipped` and count the files they
could not receive under `upstream_missing`. `alert` is set on `collect` for a source that returned to an older
file and on `compare` for rows that disappeared. `collect` carries the date of the newest official file; it
is `quiet` (never stale: the source publishes twice a year) whenever everything the source offers is published,
and not `quiet` only when the run failed or stopped before that. Its sentence tells the two good cases apart:
"N yearly files updated and published." or "Nothing new at the source.". If the source cannot be listed, the steps have no counts.
The sentence of a failed step names what failed: the official source, the published list, disk space, a
download, or the step itself. A failure after every step has run (tidying up) leaves the steps as they are.

The ledger is a report only: if it cannot be written, a warning goes to stderr and the run, its exit code
and its receipt are unchanged.

## Consumers

- **VPS:** the `vps_ops` health probe validates the receipt and Dev Monitor renders it.
- **GitHub Actions (no longer scheduled):** `python -m src.run_summary <receipt.json>` prints the annotations below and
  always exits 0. `new_version=yes` means at least one year was published.

```
::notice title=run-summary::new_version=yes|no years_checked=N ... duration_seconds=N
::warning title=run-alert::<one-sentence reason>     (only for `alert`, `error` or a missing receipt)
```

Keys are stable; new keys may be appended.
