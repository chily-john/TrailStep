import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  architectureReviewResult,
  architectureRevisionResult,
  discoveryResult,
} from "./schemas.js";

/**
 * Compact copies of the eleven payloads recorded by the 2026-12-01
 * architecture-charter run. Only oversized free-text strings are truncated
 * (each carries a `…[truncated: N chars removed]` marker) and the recording
 * host's absolute home path is normalized to `<home>`; every object key, array
 * entry and schema-relevant field is the recorded shape. The fixtures are
 * committed so the pre-coverage compatibility claim does not depend on a
 * git-ignored run directory.
 */
const fixtureDirectory = fileURLToPath(new URL("./fixtures/recorded", import.meta.url));

const EXPECTED_FIXTURES = [
  "0001-discover.json",
  "0002-draft-proposal.json",
  "0004-discover-follow-up.json",
  "0005-draft-proposal.json",
  "0007-discover-follow-up.json",
  "0008-draft-proposal.json",
  "0010-review-proposal.json",
  "0011-draft-proposal.json",
  "0013-review-proposal.json",
  "0014-draft-proposal.json",
  "0016-review-proposal.json",
] as const;

const fixtureNames = readdirSync(fixtureDirectory)
  .filter((name) => name.endsWith(".json"))
  .sort();

function schemaFor(name: string) {
  if (name.includes("review-proposal")) {
    return architectureReviewResult;
  }
  if (name.includes("draft-proposal")) {
    return architectureRevisionResult;
  }
  return discoveryResult;
}

describe("recorded 2026-12-01 payload replay", () => {
  it("commits exactly the eleven recorded payloads", () => {
    expect(fixtureNames).toEqual([...EXPECTED_FIXTURES]);
  });

  it.each(fixtureNames)("replays %s against the current schema", (name) => {
    const payload = JSON.parse(readFileSync(join(fixtureDirectory, name), "utf8")) as unknown;
    const schema = schemaFor(name);

    expect(
      schema.validate(payload),
      `${name} no longer validates. The recorded payload is pre-coverage: the new fields are optional, so a failure means the schema broke replay compatibility.`,
    ).toBe(true);
  });
});
