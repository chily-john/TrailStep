import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll } from "vitest";

import { tmpDir } from "./isolated.js";

for (const key of Object.keys(process.env)) {
  if (key.startsWith("TRAILSTEP_")) {
    delete process.env[key];
  }
}

// Vitest terminates workers without running Node `exit` hooks. Give every test
// file a private TMPDIR root and remove the whole tree in `afterAll` (after the
// file's tests and afterAll hooks, before worker teardown) so both helper dirs
// and direct mkdtemp calls are cleaned up without wiping anything prematurely.
const previousTmp: Array<[key: string, value: string | undefined]> = [];
const tmpRoot = mkdtempSync(join(tmpdir(), "trailtest-vitest-file-"));
for (const key of ["TMPDIR", "TMP", "TEMP"] as const) {
  previousTmp.push([key, process.env[key]]);
  process.env[key] = tmpRoot;
}

// Unique OS temp home per test file; cleaned up with the file-scoped temp root.
const testHome = tmpDir("trailstep-vitest-home-");
process.env.HOME = testHome;
process.env.USERPROFILE = testHome;

afterAll(() => {
  for (const [key, value] of previousTmp) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  rmSync(tmpRoot, { recursive: true, force: true });
});
