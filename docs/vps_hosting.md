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

DuckDB and its two extensions are served by the site, with pinned checksums. So are the typeface
(Source Sans 3, `src/fonts/`, with its licence) and the icons, drawn inside the pages. The only
external requests are map tiles (OpenStreetMap) and address search (data.geopf.fr).

The policy sent with every page is in `vps_ops/compose/apps/dvf_explorer.caddy`: scripts, styles
and fonts come from the site only (`script-src`, `style-src`, `font-src 'self'`). A style or a
script written inside a page is refused, so the pages hold none; the theme is applied by the page
script, and the map library only sets positions through the browser. After a change of look, open
the pages with the browser console: a refused resource is reported there.

## Publishing the pages

The pages are the content of `fronts/web/dist`, copied to `/srv/dvf_explorer/web`. Files under
`assets/` are named after their content and `index.html` names them: copy everything else first
and `index.html` last, so that nobody gets a page whose files are missing. Keep a copy of the
folder before, and delete the former `assets/` files only once the new pages are checked. A change
of `dvf_explorer.caddy` needs a reload of Caddy.

Checks before publishing: `npm test` (it covers the address of shared links,
`tests/url-state.test.ts`, and the contrast of every colour pair of `src/styles.css`), then a few
existing links opened on the new build: a commune, a filtered search, a section, an open sale. A
link shared since the first version must show the same sales: parameters are never renamed.

## What a page reads

Measured on 2026-12-28 on a copy of the published files of Gironde (13 years), first visit with an
empty cache, as transferred. "Before" is the version online since 2026-12-26.

| Page | Before | Now | Of which, now |
| --- | --- | --- | --- |
| First screen | 4.5 MB | 1.2 MB | list of places 0.85 MB |
| Link to a commune, every year (the default) | 70.4 MB | 30.9 MB | 13 sale files 15.2 MB, search engine 8.5 MB, parcel positions 5.4 MB, list of places 0.85 MB, map tiles 0.6 MB |
| Link to a commune, one year (2026) | 20.7 MB | 16.2 MB | search engine 8.5 MB, parcel positions 5.4 MB, list of places 0.85 MB, sale file 0.6 MB |
| Link to an address, sales within 300 m, every year | 70.4 MB | 30.8 MB | as for a commune |
| Link to an address, one year (2026) | 20.7 MB | 16.3 MB | as for a commune |
| "Indicateurs" of a commune | 33.8 MB | 1.4 MB | list of places 0.85 MB, figures of the department 0.3 MB |

The page used to open on the most recent year; it opens on every year since DVF_EXPLORER-046, so
a first visit to a place reads every sale file of its department. In exchange, the files of a department
are read once and stay with the search engine: a change of year, filter or page then reads no sale
file again. A search of one year reads the positions of every year, because a sale older than the
first positions (July 2021) is placed by its parcel. The history of a parcel reads the missing
years when a sale is opened, that of an address when the visitor asks for it. The search engine
starts at the first character typed, and the indicators are read by the "Indicateurs" tab only.

With every year and the most recent sales first, the page shows its first sales before the older
years are read (DVF_EXPLORER-049). Bordeaux, first visit, on the development machine: first sales
after 3.6 s and the complete search after 3.7 s at 100 Mbit/s, 11 s and 13 s at 20 Mbit/s (4.6 and
7.5 s, 16 and 29 s with the former files). The mount keeps at most 512 MB of site files: about 25
departments read over every year.

One list holds every commune and section of every year: typing a name reads nothing more. A street
or a numbered address is sent to the address service.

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

## Lighter sale files (`rebuild-site-files`)

One-time rewrite of the published department files at the same path, then creation of the files that
cover every year. Order, each step checked before the next one:

1. Keep a copy of `site/details` outside the store: the files are replaced in place.
2. Allow the new paths in the Caddy rule of `vps_ops`, reload the portal.
3. Install the new image of the weekly job. An older image drops `places` and `trends` from the
   manifest of the pages at its next run, even when nothing is new: the site then finds no place.
   Never go back to it without going back to the former pages first.
4. Pause `job@dvf-weekly-sync.timer`, run the command in its own `--exports` folder
   (`--no-publish` first: every file is rewritten and compared, none is sent), start the timer again.
5. Restart `dvf-site-mount.service`, then install the pages. The former pages read the new files,
   except for the first shared links (`mutation_key`).

A stopped run is started again with the same command: files already rewritten are skipped, and one
caught between the deletion and the renaming is put back. If the command stops on an unreadable
file, take it from the copy of step 1.

## Known limits

- The relay deletes a file before renaming its replacement. The client verifies each upload,
  sends it again after any failure, and recovers a manifest lost to a kill at that moment.
- Indicators, search files and the files that cover every year (`search/places.json.gz`,
  `kpis/departments/`) keep their name, so they change just before the manifest. A
  run that fails exactly there leaves them ahead of the transactions until the next run succeeds.
- The 1,190 files of the former host were copied and checked on 2026-12-21.

## Before opening the site to the public

- A domain, and a Caddy site separate from the private portal (`vps_ops/docs/public_sites.md`).
- Rate limits: one national search downloads about 100 files.
- A kDrive credential limited to this folder, if Infomaniak offers one.
- A new review of paths, headers and logs without the portal in front.
