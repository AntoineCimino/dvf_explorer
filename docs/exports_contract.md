# Public data export contract

The site reads these files from a private kDrive store ([vps_hosting.md](vps_hosting.md)). The code repository contains neither source TXT files nor generated
transaction data.

## Attribution and reuse

Every manifest and the Site identify the source as **DGFiP — Demandes de
valeurs foncières**, link to the [data.gouv.fr dataset](https://www.data.gouv.fr/datasets/demandes-de-valeurs-foncieres),
and state **Licence Ouverte 2.0**. Reuse must follow the dataset's conditions,
including the prohibition on indirect re-identification and external search
indexing. All Site data responses carry `X-Robots-Tag: noindex, nofollow,
noarchive`; `robots.txt` disallows crawling.

## Manifest

`exports/manifest.json` is the publication pointer. It is uploaded last so it
never points to files that are still being transferred. It contains:

- `contract_version`, `generated_at`, and the `source` attribution object;
- `kpis` and `search_index`, immutable JSON index files mapping years to
  compressed JSON bundles;
- `places`, the list of every commune and section, and `trends[code]`, the indicators of
  a department, both over every year;
- `departments[code].details[year]`, pointing to the currently published
  department Parquet file for that year;
- `snapshots[year]`, describing the current source version, SHA-256, raw
  download and Parquet paths;
- `snapshot_history[year][]`, retaining each published version and its
  downloadable source and department Parquet files;
- `row_history[]`, listing Parquet files containing additions, modifications,
  or removals between successive source versions.
- `geography[year]`, with the official geolocated source archive, immutable
  version, department lookup files, and measured row match coverage; previous
  versions are retained in `geography_history[year]`.
- `geography_source`, attributing the companion dataset to Etalab and linking
  to its [data.gouv.fr page](https://www.data.gouv.fr/datasets/demandes-de-valeurs-foncieres-geolocalisees).

## Files

- `sources/<year>/version=<n>/<source-name>.txt.gz`: deterministic gzip of the
  exact source TXT bytes; decompressing it reproduces the source file.
- `details/<year>/version=<n>/<department>.parquet`: typed transaction rows for
  that source version, partitioned by department, the rows of one parcel together. Previous
  versions remain available. Files published before 2026-12-28 also held `mutation_key`, more than
  half of their weight; the site computes it for the links that use it (`MUTATION_KEY_SQL`) and
  reads both layouts. `rebuild-site-files` rewrites the current files at the same path, after
  checking that every row is unchanged.
- `history/<year>/versions=<old>-<new>.parquet`: changed rows and old/new
  values; unchanged rows are represented by the retained source snapshots and
  an unchanged count in the refresh summary.
- `kpis/<year>.json.gz` and `search/<year>.json.gz`: year-level indicators and
  place search indexes. The browser fetch layer decompresses these gzip bundles.
- `search/places.json.gz`: `communes[]`, one entry per commune of any year with its latest name and
  postcode, and `sections`, its cadastral sections grouped by postcode (`""` when unknown).
- `kpis/departments/<department>.json.gz`: `communes` and `national`, the rows of every
  `kpis/<year>.json.gz` for the communes of the department and for the country.
  These two kinds of files are rebuilt from the yearly ones each time a year is published, and are
  overwritten in place just before the manifest.
- `geography/sources/<year>/version=<n>/<source-name>.csv.gz`: original public
  DVF geolocation publication, retained byte-for-byte.
- `geography/<year>/version=<n>/<department>.parquet`: unique parcel and
  transaction keys with validated coordinates, joined to sales by the browser.

## Hosting protocol

- Site reads: `GET` and `HEAD <site>/data/<export-path>`, with byte ranges and no-index headers.
  Only the reduced manifest, details, geography, indicators and search files are served. Official
  source files, row history and the full manifest are private.
- Writes: only the weekly job, through a relay limited to the store and started for each run.
- Refresh jobs write new versioned files first, then indicators and indexes,
  and the manifest last. They never delete prior source or detail versions.

## Refresh behavior

The weekly job discovers resources from the data.gouv.fr dataset API. A year is skipped
without any download when the registry row for the resource's URL and modification date is
the version the public manifest serves. Otherwise the resource is downloaded, its official
checksum is checked, and SHA-256 is computed over the extracted source TXT. Known bytes
are skipped; changed bytes are parsed, compared with the previous public snapshot, and
exported under a new version.

Each year is published on its own, files first and manifest last, so a failed run resumes
at the first unpublished year. A version that was never published is forgotten and its
number reused, so public versions stay consecutive. Files the host already serves with the same MD5 (its ETag)
are not sent again. A manifest that would drop any published year, version, history or
geography entry is refused, and so is a run whose registry lists versions while the host
has no manifest.

`snapshots[year]` and `snapshot_history[year][]` also carry `source_url`,
`source_last_modified`, `source_size`, `source_fetched_at` and `source_origin` for versions
published since 2026-12. They let a lost `source_files.csv` registry be rebuilt from the
public manifest. Raw data, Parquet and row history go only to the separate data host.

The same job then checks the DVF geolocation CSV.GZ resources of the official companion
dataset: checksum and size, parcel matching against the current snapshot (restored from
the public host if needed), coverage, and immutable department indexes. An unchanged
resource is skipped.
