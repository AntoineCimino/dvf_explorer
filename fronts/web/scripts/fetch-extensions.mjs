// DuckDB loads its Parquet and JSON readers at run time. This site serves them itself rather than
// using extensions.duckdb.org, so the page runs no third-party code. DuckDB also checks their
// signature. The version must match the engine in @duckdb/duckdb-wasm: update both together.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const folder = "v1.4.3/wasm_eh";
const checksums = {
  "json.duckdb_extension.wasm": "b997276c8e15cc3ebdeda340d73d15dc1c4f4755ad281280451cb0a2f79302e9",
  "parquet.duckdb_extension.wasm": "22765c8f7dc741cda2b571a66ac7bb355295d7d69a6c37e5315b265672984f55",
};

for (const [name, expected] of Object.entries(checksums)) {
  const valid = (bytes) => createHash("sha256").update(bytes).digest("hex") === expected;
  const target = new URL(`../public/duckdb/${folder}/${name}`, import.meta.url).pathname;
  const present = await readFile(target).catch(() => null);
  if (present && valid(present)) continue;
  const response = await fetch(`https://extensions.duckdb.org/${folder}/${name}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!response.ok || !valid(bytes)) throw new Error(`${name} does not match its pinned checksum.`);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
}
