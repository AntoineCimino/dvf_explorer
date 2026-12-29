import assert from "node:assert/strict";
import test from "node:test";
import { namedCommunes } from "../src/year-files.ts";

test("rows without a commune name cannot break the table", () => {
  assert.deepEqual(namedCommunes([{ commune: null, insee_code: "29246" }]), [{ commune: "Commune 29246", insee_code: "29246" }]);
  assert.deepEqual(namedCommunes(undefined), []);
});
