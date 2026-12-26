# DVF Explorer roadmap

## Goal

DVF Explorer est un outil public pour retrouver et consulter facilement les
ventes immobilières publiées dans les données DVF. Il doit couvrir les années
disponibles, y compris les archives historiques sauvegardées localement,
permettre de rechercher, filtrer et trier les ventes, d’examiner le détail
d’une transaction et de télécharger les données publiques. Le projet conserve
les publications successives, automatise l’intégration des futures publications
et attribue clairement les données à la DGFiP en renvoyant vers data.gouv.fr.

## Delivery order

### Local pipeline

- **Data audit (implemented):** every new ingestion compares independent raw-TXT
  CSV counts and per-department counts with the generated Parquet, checks the
  source SHA-256 against the registry, reports exact duplicate rows and date
  range, and stops on mismatches. `python -m src.main audit` also checks the
  export manifest and emits a path-free JSON report.
- **013 — Public repository hygiene:** attribution, license, ignore rules, and
  crawler protections.
- **001 — Source registry:** record byte hashes and version metadata without
  storing private source paths.
- **002 — Typed parser:** normalize supported source headers into deterministic
  department-partitioned Parquet and expose a unified DuckDB view.
- **003 — Stable identities:** normalized row hashes and mutation keys.
- **004 — Snapshot comparison:** classify additions, modifications, removals,
  and duplicates while retaining prior values.

### Data delivery and geography

- **016 — Public code repository:** publish this code repository; never publish
  the private workspace repository.
- **000 — Hosting validation:** GitHub Releases failed CORS/no-index checks;
  the Site's same-origin R2 routes support byte ranges and no-index headers.
- **005 — Historical import:** local `import-archive` command stages TXT or ZIP
  snapshots, processes them in millésime/version order, and keeps source paths
  and credentials local.
- **006 — Geography (implemented for current publications):** discover matching
  geospatial resources, publish the original files and department indexes, and
  report match coverage by year. The weekly refresh handles revisions.
- **015 — Historical parcel matching:** exact parcel matching is implemented
  wherever an official compatible geolocation publication exists. Older rows
  without a defensible exact match remain unlocated; do not infer coordinates
  from an address or a neighboring parcel. Extend coverage when historical
  archives and compatible parcel vintages are available.
- **007 — Export contract:** versioned department Parquet, year-level KPI and
  search bundles, source archives, row-history files, and an attribution-rich
  manifest are published to the separate data host.
- **008 — Scheduled refresh:** a weekly job discovers resources
  dynamically, compares changed snapshots against the previous public Parquet,
  publishes versioned files, and commits safe source metadata only.
- **014 — Backup and restore:** document and exercise a reproducible backup
  and restore path. The public data host retains immutable source and Parquet
  versions; `python -m src.main restore` restores a chosen snapshot locally.

### Explorer fronts and operations

- **011 — Claude artifact:** provide national KPIs, place search, details, and
  maps, with the required no-index protections.
- **012 — ChatGPT Site:** provide the same user features against the shared
  export contract, with the required no-index protections.
- **009 — Repository-size alert:** warn before code repository growth becomes
  operationally unsafe. `.github/workflows/repository_health.yml` warns at
  100 MiB and fails at 500 MiB.
- **010 — Scheduled-job monitoring:** surface refresh failures and stale runs.
  The VPS health probe reads the run receipt and Dev Monitor shows it in the daily digest.

### Sale explorer usability backlog

**Redesign of the site (2026-12-23).** The site opens on a search; a commune, a cadastral
section or an address shows its sales in one action, as a list beside the map, as a table or on
the map alone, with the indicators on a second tab. One result is one sale: the rows of the same
date, nature, price and commune. A numbered address is searched by distance on the published
parcel positions (150 m to 1 km, inside its department), and by street name for the years
without positions. Shared links keep every parameter: `fronts/web/src/url-state.ts` reads and
writes them, with tests, and the former and the new pages were compared on the published data.
Keyboard journeys were checked in a browser; an accessibility audit with tools and users is
still to do (UI-009). Still open: the indicators give one median for all property types, and a
search by distance stops at the department border. The items below keep their history.

**Every sale on the map, and the history of an address (2026-12-24).** A place opens on every
published year. The map holds one pin per parcel for every sale found, up to 30,000 parcels, and a
sale is read when its pin is opened. A parcel does not move, so a sale older than the first
positions (July 2021) is placed, and found by distance, when its parcel was sold again since. The
detail of a sale lists the other sales of its parcel and, for the same lots or the same single
building, how the price changed; a numbered address shows its own sales of every year; a selection
shows its median price per square metre year by year and per type. Every sale with a
published price counts, whatever its price or its nature (owner decision of 2026-12-24 and 25): the
page names the nature it starts from, gives two sales of one day as a gap without a direction, and
recognises a sale of more than five lots by the five published and their number.

**First sales before every year is read (2026-12-25, DVF_EXPLORER-049).** With every year and the
most recent sales first, the first page shows as soon as the newest yearly files fill it. The number
of sales, the medians and the map wait for every year: they are never those of a part.

- **UI-001 — Result semantics and detail (implemented):** define a result as a source row and
  clearly explain when one mutation spans multiple properties or parcels.
- **UI-002 — National search (partially implemented):** search every published
  department without requiring a commune first; support department, postal
  code, commune, cadastral section, and year scopes. When geocoding returns a
  street/number, the transaction filter is prefilled and applied as a text
  match. Exact-address precision, formatting variants, and search usability
  still need validation against known records and users.
- **UI-003 — Filters (implemented):** add date bounds, price and surface ranges, rooms, local
  type, mutation nature, and removable active filters with input validation.
- **UI-004 — Results controls (implemented):** exact result count, sortable columns, stable
  ordering, selectable page size, and first/previous/next/last navigation.
- **UI-005 — Shareable state (partially implemented):** encode territory, year,
  filters, sort, page, and selected sale in the URL; restore the view on reload
  and browser navigation. Missing sale links now report that the linked row is
  unavailable instead of opening another row. Browser-history and shared-link
  journeys still need validation against live published data.
- **UI-006 — Detail and export (implemented):** show available source fields and export all
  normalized source fields and export all filtered results, with a clear notice
  when an export is large.
- **UI-007 — Map and geography (implemented):** synchronize list and map selection; publish
  only defensible geographic matches and show when rows have no coordinates.
- **UI-008 — Indicator explorer (partially implemented):** search, sort, paginate,
  and open commune sales from the commune indicators. Each row now displays its
  year, all-years counts distinguish commune-year results from distinct
  communes, the latest available year is selected after URL restoration, and a
  selected commune shows its published median-price-per-square-metre series,
  with source semester labels where available. The chart separately labels
  total mutation counts and explains that the eligible €/m² sample count is not
  present in the current KPI contract. Statistical definitions and the full
  location deep dive still need independent data review and design work.
- **UI-009 — Mobile and keyboard (implementation present, validation pending):**
  filter panels, result tables, suggestions, and sale details have responsive
  and keyboard affordances. Confirm the core user journeys with accessibility
  checks and representative users before marking complete.
- **UI-010 — Nearby comparable locations:** add an explicit radius selector and
  nearby commune/neighborhood results with distance, property mix, period,
  sample size, price level, and trend. Use defensible official geographic
  points or boundaries; do not use transaction-parcel centroids as commune
  locations. Define similarity criteria and show when the available sample is
  too small.
- **UI-011 — Address and cadastral precision:** verify that address queries
  match the published DVF number/street fields and that section queries match
  both INSEE code and cadastral section. Clearly label when summaries fall back
  to commune-level KPIs.
- **UI-012 — KPI observation counts:** publish per-metric eligible sample counts
  (especially mutations with a usable built surface for €/m²) alongside total
  mutations. Keep the observation unit and aggregation rules in the export
  contract, and regenerate all currently published annual KPI bundles.

The source data currently present on the separate data host covers 2021–2026.
Official geolocation files and department indexes cover 2021-S2 through
2026-S1; measured row coverage ranges from 95.0% to 98.8%. Matching uses the
mutation date, disposition, department, and parcel identifier. Rows without a
unique valid match remain in the results without coordinates. Both source CSVs
and indexes are downloadable from the Site and refreshed weekly.

Historical local publications from 2014 onward still need to be located and
imported before that part of the goal is complete. The sale table currently
queries published Parquet files in the browser; nationwide searches can involve
many department files, so a more efficient query service or search index may be
needed as coverage grows.

The independent raw-TXT-to-Parquet audit passes for every local published
snapshot currently available (2021–2026). It confirmed matching total and
department row counts and registered source checksums. Re-run it for each
historical archive as it is recovered; audit scope and limitations are in
[`docs/data_audit.md`](data_audit.md).

## Proposed DVF/DPE public-interest extension — 2026-11-05

### DVF-DPE-001 Assess historical sales and national DPE linkage

**Priority:** MEDIUM  **Size:** M  **Status:** TODO (study only)
**Deps:** none for scoping; recovering historical DVF and sourcing/versioning DPE are prerequisites for comprehensive results.
**Files:** `docs/roadmap.md`, `docs/exports_contract.md`, future domain ingestion/matching modules after design.
**Owner decision (2026-11-05):** DPE now belongs to DVF Explorer. The inherited
prototype, Docker setup and tests are in `dpe/`; active domain work is tracked
in `docs/dpe_backlog.md` (DPE-001 through DPE-004). The generic framework is
archived for possible later reuse. The transfer does not implement real DPE ingestion.

#### User Intent
- Combine official DVF publications and recovered historical archives with the national DPE datasets to study energy-performance distributions and DPE data quality in France, as an open-source public-interest project.
- Maintain DPE domain work in DVF Explorer; keep generic framework work frozen in its archive until explicitly resumed.

**Work:**
- [ ] Define what “DPE quality” means: energy performance, dataset coverage/completeness, consistency or diagnostic reliability. Do not claim that linking sales and DPE proves the physical accuracy of a diagnosis.
- [ ] Inventory official DPE datasets, dates, schema changes, identifiers, reuse conditions and storage/update requirements; distinguish all available DPE records from complete national housing coverage.
- [ ] Specify address/building/parcel and temporal matching, multiple diagnoses per property, repeated sales and multi-property mutations; retain provenance, confidence, unmatched and ambiguous records. Never force a one-to-one match or attach a later DPE to an earlier sale without an explicit analytical rule.
- [ ] Propose coverage and uncertainty indicators and validate a bounded sample against source records before any national ingestion or publication.
- [x] Transfer DPE domain ownership and prototype to DVF Explorer (`dpe/`).
- [ ] Define export/API boundaries and measured disk/RAM requirements through `docs/dpe_backlog.md`; the archived framework is not a blocking dependency.
**Done when:**
- [ ] A source-backed feasibility/design note defines the question, matching rules, limitations and acceptance measures.
- [ ] A bounded validation protocol and implementation backlog are proposed; no new data ingestion or public publication is implied by this planning ticket.
- [ ] Existing attribution, no-index and non-re-identification gates remain explicit for combined outputs.

## Data handling gates

- Never commit raw DVF files or generated transaction-level exports to this
  repository; store downloadable snapshots and exports only on the separate
  Site data host.
- Do not expose private filesystem paths, archive credentials, or user account
  details in source, logs, or metadata.
- Do not enable person re-identification or external search indexing of DVF
  information.
- Attribute the source in the Site and every manifest, preserve its reuse terms,
  and keep all data responses out of search indexes.
