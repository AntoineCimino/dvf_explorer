# Hosting on the VPS, data on kDrive

Owner decision, 2026-12-21: the VPS holds code only, the data lives on kDrive, and the official
source files must not be reachable from the site. The site stays private behind the portal's
Google sign-in until a domain and a public security review are approved.

```text
kDrive /Apps-Data/immo/dvf_explorer/store/
  private/   authoritative manifest, official TXT and geolocation files, version comparisons
  site/      reduced manifest, department Parquet files, indicators, search index
```

| Part | How it reaches the data |
| --- | --- |
| Weekly job | `dvf-store-relay.service`: WebDAV relay limited to `store/`, up only during a run, single-use password, reachable only from the `dvf-store` Docker network |
| Web pages | `dvf-site-mount.service`: read-only mount of `store/site`, served by the portal's Caddy at `/dvf/` |

The VPS kDrive credential opens the whole account, so it stays with root: neither the job
container nor Caddy ever receives it. `src/store.py` decides the folder of each file and refuses
an unknown kind; the reduced manifest lists its fields one by one, so a new private field does not
leak. Caddy accepts only the expected file names. A person allowed on the site can still read the
transactions it displays, since the browser queries the department files.

Every upload is read back and compared before it replaces a file. A run writes the site manifest,
then the private one, which marks the version as published. The next run restores a site manifest
that does not match the private one. The mount keeps at most 512 MB of
already published site files in `/var/cache/dvf-site`; the job deletes its working files.

The VPS code is in `vps_ops`: `systemd/dvf-*.service`, `systemd/job-dvf-weekly-sync.conf`,
`compose/jobs/dvf-weekly-sync.yml` and `compose/apps/dvf_explorer.{yml,caddy}`.

## Site build

```sh
cd fronts/web && npm ci --ignore-scripts && npm run build   # DVF_BASE=/ for its own domain
```

DuckDB and its two extensions are served by the site, with pinned checksums. The only external
requests are map tiles (OpenStreetMap) and address search (data.geopf.fr).

## Relay network

```sh
sudo docker network create --subnet 172.30.77.0/28 --gateway 172.30.77.1 \
  -o com.docker.network.bridge.name=br-dvf-store dvf-store
sudo ufw allow in on br-dvf-store from 172.30.77.0/28 to 172.30.77.1 port 8099 proto tcp
```

The firewall refuses other networks. The relay stops when nothing needs it, so any manual command
must run as a unit that requires it:

```sh
sudo systemd-run --collect --wait --pipe -p Requires=dvf-store-relay.service \
  -p After=dvf-store-relay.service -p EnvironmentFile=/run/dvf-store/env <command>
```

## Known limits

- The relay deletes a file before renaming its replacement. The client verifies each upload,
  sends it again after any failure, and recovers a manifest lost to a kill at that moment.
- Indicators and search files keep one name per year, so they change just before the manifest. A
  run that fails exactly there leaves them ahead of the transactions until the next run succeeds.
- The 1,190 files of the former host were copied and checked on 2026-12-21.

## Before opening the site to the public

- A domain, and a Caddy site separate from the private portal (`vps_ops/docs/public_sites.md`).
- Rate limits: one national search downloads about 100 files.
- A kDrive credential limited to this folder, if Infomaniak offers one.
- A new review of paths, headers and logs without the portal in front.
