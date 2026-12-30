import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { commandUsageLines } from "./command-catalog.js";
import {
  CLI_README_TARGET_PATH,
  CLI_SKILL_TARGET_PATH,
  renderReadmeCommonCommands,
  renderSkillCommandCatalog,
  syncCliCommandDocs,
} from "./usage-sync.js";

const createdRoots: string[] = [];

afterEach(() => {
  for (const root of createdRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function fixtureRoot(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "trailstep-usage-sync-"));
  createdRoots.push(root);
  for (const [path, content] of Object.entries(files)) {
    const absolute = join(root, path);
    mkdirSync(join(absolute, ".."), { recursive: true });
    writeFileSync(absolute, content, "utf8");
  }
  return root;
}

const SKILL_FIXTURE = "# skill\n\n## CLI command catalog\n\n```bash\nold\n```\n\ntail\n";
const README_FIXTURE = "# readme\n\n## Common commands\n\n```bash\nold\n```\n\ntail\n";

describe("CLI command docs sync", () => {
  it("rewrites only the two sanctioned command blocks from commandUsageLines", () => {
    const root = fixtureRoot({
      "trailstep-skill/SKILL.md": SKILL_FIXTURE,
      "README.md": README_FIXTURE,
      "OTHER.md": "untouched\n",
    });

    const result = syncCliCommandDocs({ cliRoot: root });

    expect(result.changed).toEqual([CLI_SKILL_TARGET_PATH, CLI_README_TARGET_PATH]);
    expect(result.unchanged).toEqual([]);
    expect(readFileSync(join(root, "trailstep-skill/SKILL.md"), "utf8")).toBe(
      renderSkillCommandCatalog(SKILL_FIXTURE),
    );
    expect(readFileSync(join(root, "README.md"), "utf8")).toBe(
      renderReadmeCommonCommands(README_FIXTURE),
    );
    expect(readFileSync(join(root, "OTHER.md"), "utf8")).toBe("untouched\n");
    expect(readdirSync(root).sort()).toEqual(["OTHER.md", "README.md", "trailstep-skill"]);
    expect(readFileSync(join(root, "trailstep-skill/SKILL.md"), "utf8")).toContain(
      commandUsageLines().join("\n"),
    );
  });

  it("reports unchanged targets without writing when the blocks already match", () => {
    const root = fixtureRoot({
      "trailstep-skill/SKILL.md": renderSkillCommandCatalog(SKILL_FIXTURE),
      "README.md": renderReadmeCommonCommands(README_FIXTURE),
    });
    const writes: string[] = [];

    const result = syncCliCommandDocs({
      cliRoot: root,
      writeText: (path) => writes.push(path),
    });

    expect(result.changed).toEqual([]);
    expect(result.unchanged).toEqual([CLI_SKILL_TARGET_PATH, CLI_README_TARGET_PATH]);
    expect(writes).toEqual([]);
  });

  it("fails clearly with command and target path when the skill heading is missing", () => {
    const root = fixtureRoot({
      "trailstep-skill/SKILL.md": "# skill without the heading\n",
      "README.md": README_FIXTURE,
    });

    expect(() => syncCliCommandDocs({ cliRoot: root })).toThrow(
      `pnpm arch:sync: ${CLI_SKILL_TARGET_PATH} is missing the "## CLI command catalog" heading`,
    );
    // Both files were validated before either write, so README stayed untouched.
    expect(readFileSync(join(root, "README.md"), "utf8")).toBe(README_FIXTURE);
  });

  it("fails clearly with command and target path when the README fence is missing", () => {
    const root = fixtureRoot({
      "trailstep-skill/SKILL.md": SKILL_FIXTURE,
      "README.md": "# readme\n\n## Common commands\n\nno fence here\n",
    });

    expect(() => syncCliCommandDocs({ cliRoot: root })).toThrow(
      `pnpm arch:sync: ${CLI_README_TARGET_PATH} is missing a bash fenced block`,
    );
    expect(readFileSync(join(root, "trailstep-skill/SKILL.md"), "utf8")).toBe(SKILL_FIXTURE);
  });
});
