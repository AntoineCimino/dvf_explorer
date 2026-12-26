/** The query engine of the page, and the published files it holds. */
import type { AsyncDuckDB, WorkerTaskVariant } from "@duckdb/duckdb-wasm";
import duckdbModule from "@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url";
import duckdbWorker from "@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url";

const BASE = import.meta.env.BASE_URL;
const DATA = `${BASE}data`;
const DOWNLOADS = 6; // At a time: what a browser opens to one server.

/** How browsers word a crash of the compiled engine, as opposed to a query it refuses. */
const CRASH = /RuntimeError|memory access out of bounds|index out of bounds|unreachable|null function|indirect call/i;

let databasePromise: Promise<AsyncDuckDB> | null = null;

export async function getDatabase() {
  if (!databasePromise) {
    const starting: Promise<AsyncDuckDB> = (async () => {
      const duckdb = await import("@duckdb/duckdb-wasm");
      /*
       * When the engine stops (out of memory, a worker that does not load), the library forgets what was waiting
       * for it, and the page would wait for ever. Here every wait fails instead: the search says so, and the next
       * one starts another engine.
       */
      class Engine extends duckdb.AsyncDuckDB {
        private stopped: Error | null = null;
        protected override onError(event: ErrorEvent) {
          this.stop(event.message);
          super.onError(event);
        }
        private stop(reason: string) {
          if (this.stopped) return;
          const stopped = new Error(`The query engine stopped: ${reason}`);
          this.stopped = stopped;
          for (const task of this._pendingRequests.values()) task.promiseRejecter(stopped);
          if (databasePromise === starting) {
            databasePromise = null;
            forgetFiles(); // They went with the engine.
          }
          void this.terminate();
        }
        protected override postTask<W extends WorkerTaskVariant>(task: W, transfer?: ArrayBuffer[]) {
          if (this.stopped) return Promise.reject(this.stopped);
          return super.postTask(task, transfer).catch((error: unknown) => {
            // A crash the worker reports as the answer to a query: its memory can no longer be trusted.
            if (CRASH.test(String(error))) this.stop(String(error));
            throw error;
          });
        }
      }
      // Served by this site: no third party can change the code that runs here.
      const worker = new Worker(duckdbWorker);
      const database = new Engine(new duckdb.VoidLogger(), worker);
      await database.instantiate(new URL(duckdbModule, window.location.origin).toString());
      // Decimals would otherwise arrive as text and prices would be shown as missing.
      await database.open({ query: { castDecimalToDouble: true } });
      const connection = await database.connect();
      await connection.query(`SET custom_extension_repository = '${new URL(`${BASE}duckdb`, window.location.origin)}'`);
      // The engine would otherwise keep parts of a file under its name, and mix them with the file published again under that name.
      await connection.query("SET enable_external_file_cache = false");
      await connection.close();
      return database;
    })();
    databasePromise = starting;
    // Forgotten when it does not start: the next search tries again.
    starting.catch(() => { if (databasePromise === starting) databasePromise = null; });
  }
  return databasePromise;
}

/** Starts the engine before the first search asks for it. A failure is reported by that search. */
export function warmEngine() {
  void getDatabase().catch(() => undefined);
}

/*
 * A file given to the engine by its address is read again by each query. The page therefore reads each file
 * of a department once and hands its content over: the next searches of that department find it there.
 */
const files = new Map<string, Promise<void>>(); // One reading per published path, shared by every caller.
const held = new Set<string>(); // The paths the engine holds.
let department = ""; // The only one kept: its files weigh tens of megabytes.
let turn = 0; // Changes with the department: what was being read for the one before is given up.
let emptied: Promise<void> = Promise.resolve(); // The files of the department before leave first.
let running = 0;
const waiting: Array<{ path: string; start: () => void }> = [];

/** The engine that held the files is gone: what was being read for it is given up, and the next search reads them again. */
function forgetFiles() {
  department = "";
  turn += 1;
  files.clear();
  held.clear();
  emptied = Promise.resolve();
}

function readFile(path: string) {
  const known = files.get(path);
  if (known) return known;
  const mine = turn;
  const current = () => { if (mine !== turn) throw new Error(`${path}: another department was chosen`); };
  const reading = (async () => {
    await emptied;
    if (running < DOWNLOADS) running += 1;
    else await new Promise<void>((start) => waiting.push({ path, start })); // Takes the place of the download that ends.
    try {
      current();
      // The browser asks whether its copy is still the published one: a file read again after a reload is not downloaded again.
      const response = await fetch(`${DATA}/${path}`, { cache: "no-cache" });
      if (!response.ok) throw new Error(`${path}: ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const database = await getDatabase();
      current();
      await database.registerFileBuffer(path, bytes);
      current(); // Dropped meanwhile, with the others of its department.
      held.add(path);
    } finally {
      const next = waiting.shift();
      if (next) next.start();
      else running -= 1;
    }
  })();
  files.set(path, reading);
  // Forgotten when it fails: the next search tries again.
  reading.catch(() => { if (files.get(path) === reading) files.delete(path); });
  return reading;
}

/**
 * Makes published files of one department readable by the engine, each under its published path
 * ("details/2025/version=1/33.parquet"), which is unique and carries its version. A file already there is not
 * read again. `onProgress` is called only when something has to be read.
 */
export async function loadFiles(code: string, paths: string[], onProgress?: (done: number, total: number) => void) {
  warmEngine(); // It starts while the files travel, not after them.
  if (code !== department) {
    const former = [...files.keys()];
    const before = emptied;
    department = code;
    turn += 1;
    files.clear();
    held.clear();
    emptied = (async () => {
      await before;
      if (!former.length) return;
      const database = await getDatabase();
      await Promise.all(former.map((name) => database.dropFile(name)));
    })().catch(() => undefined); // A file that stays is memory lost, not a wrong answer.
  }
  const missing = paths.filter((path) => !held.has(path));
  // What is asked now goes before what still waits for an earlier choice, in the order asked.
  const rank = new Map(paths.map((path, index) => [path, index]));
  waiting.sort((left, right) => (rank.get(left.path) ?? paths.length) - (rank.get(right.path) ?? paths.length));
  let done = paths.length - missing.length;
  if (missing.length) onProgress?.(done, paths.length);
  let over = false; // After a failure, the files still on their way must not bring "reading" back over the error.
  try {
    await Promise.all(missing.map(async (path) => {
      await readFile(path);
      done += 1;
      if (!over) onProgress?.(done, paths.length);
    }));
  } finally { over = true; }
}

/**
 * The engine, holding the files of a search already shown: they are read again when the engine that held them
 * has stopped. A search of another department started meanwhile keeps the engine: this one fails.
 */
export async function engineWith(code: string, paths: string[], onProgress?: (done: number, total: number) => void) {
  if (department && department !== code) throw new Error(`${code}: another department was chosen`);
  await loadFiles(code, paths, onProgress);
  return getDatabase();
}

/** True when the engine holds every one of these files of a department: asking for them then reads nothing. */
export const holdsFiles = (code: string, paths: string[]) => code === department && paths.every((path) => held.has(path));
