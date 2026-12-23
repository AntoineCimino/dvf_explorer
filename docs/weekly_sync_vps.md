# Weekly sync on the VPS

Status: installed on 2026-12-21. The VPS timer is the only scheduler. An unchanged week has run in
production; a new source version has not yet been published to kDrive by this job.

| Item | Value |
| --- | --- |
| Job | `dvf-explorer-weekly-sync@dvf_explorer`, instance `dvf-weekly-sync` |
| Schedule | `job@dvf-weekly-sync.timer`, Mondays 12:05 Europe/Paris |
| Definition | `vps_ops`: `compose/jobs/dvf-weekly-sync.yml`, `systemd/job-dvf-weekly-sync.conf` |
| State | `/srv/vps-jobs/dvf-weekly-sync/prod/state` (UID 10030), disposable |
| Receipt | `state/receipt.json`, contract in [run_summary.md](run_summary.md) |
| Run ledger | `state/runs.jsonl`, one line per run with a result per step ([run_summary.md](run_summary.md)); not read by the probe until it is given `--ledger dvf-explorer-weekly-sync@dvf_explorer=/srv/vps-jobs/dvf-weekly-sync/prod/state/runs.jsonl` |
| Data | kDrive, through a relay started for each run: [vps_hosting.md](vps_hosting.md) |
| New data e-mail | `dvf-notify.service`, started after each run: one e-mail per batch of new versions on kDrive, with their paths and a check of the files |
| Secret | None of its own; `/etc/vps-ops/jobs/dvf-weekly-sync/.env` holds only `DVF_IMAGE` |

kDrive holds the durable copy. If the state directory is lost, the image's
`source_files.csv` and the private manifest rebuild the registry. The VPS has no GitHub
write credential, so `source_files.csv` in this repository is no longer updated
automatically: refresh it from the state when building a new image.

## Measurements (2026-12-21, PC, 1 CPU, 1.5 GiB container, DuckDB 900 MB)

| Case | Duration | Memory | Extra disk |
| --- | --- | --- | --- |
| Unchanged week | 1 s | 33 MiB | about 1 MiB |
| Full rebuild of 2022, the largest year | 264 s | no OOM kill; 0.5 GiB anonymous | 936 MiB |
| 2022 compared with a version changed on 3% of rows | 148 s | 1.05 GiB anonymous | 551 MiB |
| 2022 parcel locations | 18 s | no OOM kill | 182 MiB |

Rebuilt files were byte-identical to the published ones.

VPS rehearsal, same day and limits, image `c030bb2`, full rebuild of 2022 without publishing:
502 s, 0.5 GiB anonymous memory, no OOM kill, at least 2.2 GiB of host memory still available.
All 102 rebuilt data files matched the public MD5s. `manifest.json` differed; it is regenerated
by each run and its content was not compared. Free disk fell by 3.2 GiB, of which about 2.3 GiB
remained after cleanup and coincided with an unrelated image build, leaving about 0.9 GiB for
this job. Comparison with a changed version and uploads were not measured on the VPS.

**Disk headroom is not sufficient yet.** The guard wants 20 times the archive size above the
6 GiB reserve, so about 7.6 GiB free for 2022, and 6.1 GiB were free after the rehearsal. An
unchanged week needs no such space, but a new release would stop with `disk_failed`.

At the VPS speed, rebuilding six years takes about 50 minutes before comparisons; the job
allows 175 minutes, and a stopped run resumes at the first unpublished year. The job
refuses a file that could leave less than 6 GiB free.

A source format change that makes every stored row differ falls back to hashing all rows
in Python: allow over 15 minutes per year for that comparison.

## Install (operator, from the reviewed `vps_ops` checkout)

1. Build the image from a clean commit, load it and note its ID:
   ```sh
   docker build -t dvf-explorer:$(git rev-parse --short HEAD) .
   docker save dvf-explorer:$(git rev-parse --short HEAD) | ssh "$VPS" sudo docker load
   ```
2. Create the state directory and lock on the VPS:
   ```sh
   sudo install -d -m 0755 /srv/vps-jobs/dvf-weekly-sync /srv/vps-jobs/dvf-weekly-sync/prod
   sudo install -d -m 0755 -o 10030 -g 10030 /srv/vps-jobs/dvf-weekly-sync/prod/state
   sudo install -m 0660 -o root -g deploy /dev/null /srv/vps-jobs/dvf-weekly-sync/lock
   ```
3. Write `DVF_IMAGE=sha256:...` to `/etc/vps-ops/jobs/dvf-weekly-sync/.env` (root, 0600) and
   install the relay and its Docker network ([vps_hosting.md](vps_hosting.md)).
4. Install `compose/jobs/dvf-weekly-sync.yml` and `scripts/run_job.sh` under `/opt/vps_ops`,
   and `systemd/job-dvf-weekly-sync.conf` as
   `/etc/systemd/system/job@dvf-weekly-sync.service.d/limits.conf`.
5. Add the VPS binding to the private registry as disabled, stage the timer with
   `src.stage_job_timer --calendar 'Mon *-*-* 12:05:00 Europe/Paris'` and install it disabled.
6. Install the new `healthcheck.py`. Leave the probe arguments for the cutover: a monitored
   job with a disabled timer is reported as an error.

## Rehearse

Rebuild one year in a separate directory. `--no-publish` never uploads:

```sh
docker run --rm --init --read-only --cap-drop ALL --user 10030:10030 --memory 1536m \
  --memory-swap 1536m --cpus 1 --tmpfs /tmp:size=64m -e TMPDIR=/state/tmp \
  -e DVF_DUCKDB_MEMORY_LIMIT=900MB -e DVF_EPHEMERAL_RAW=1 -e DVF_SITE_URL="$SITE" \
  -v "$REHEARSAL_DIR:/state" "$DVF_IMAGE" weekly --state-dir /state \
  --seed-registry /app/source_files.csv --min-free-gib 6 --no-publish --force-year 2022
```

Compare the MD5 of the rebuilt files with the published copy on kDrive, then delete the directory.

## Cutover and rollback

GitHub Actions stopped on 2026-12-21: its workflow published to the former ChatGPT Site host, which
is being closed, and was removed. The VPS timer is the only scheduler. The probe wrapper carries
`--job dvf-weekly-sync=648000 --dvf-receipt /srv/vps-jobs/dvf-weekly-sync/prod/state/receipt.json`.

To pause the job, run `sudo systemctl disable --now job@dvf-weekly-sync.timer`, wait until the
service and its container have stopped, and remove the two probe arguments. The site keeps serving
the data already published. There is no other scheduler to fall back to.

## E-mail about new data

`dvf-notify.service` (`vps_ops`: `src/dvf_notify.py`) starts after each weekly run, even a failed one,
which may already have published a year. It reads the manifest on kDrive, checks that the files are
there and that the application serves them, then writes to the owner through the digest's mail
account. Nothing new means no e-mail. Announced versions are kept in
`/var/lib/dvf-notify/announced.json`; if the e-mail fails, the next run sends it. If that file is
lost, the service fails until it is run once with `--baseline`.

A manual import is announced by the next weekly run, or at once with
`sudo systemctl start dvf-notify.service`.
