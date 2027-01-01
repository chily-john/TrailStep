import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

describe("public package positioning", () => {
  it("frames @mountain/flows as a public reusable workflow package with docs matching exports", async () => {
    const packageJson = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    ) as {
      description?: string;
      files?: string[];
      keywords?: string[];
      trailstep?: {
        workflows?: Record<string, string>;
        cleaners?: Record<string, string>;
      };
    };
    const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
    const indexSource = await readFile(new URL("./index.ts", import.meta.url), "utf8");

    // Shared package metadata (license, repository, bugs, homepage, publish
    // config, files/main/types/exports, README/LICENSE presence and package
    // name) is validated by the single home in scripts/check-public-package-metadata.ts.
    const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
    const metadataCheck = spawnSync(
      process.execPath,
      [
        join(repoRoot, "scripts", "check-public-package-metadata.ts"),
        "--package",
        "mountain/flows",
      ],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(
      metadataCheck.status,
      `public package metadata check failed:\n${metadataCheck.stdout}${metadataCheck.stderr}`,
    ).toBe(0);
    expect(metadataCheck.stdout).toContain("Public package metadata verified for mountain/flows.");

    expect(packageJson.description).toMatch(/public|reusable|general-purpose/i);
    expect(packageJson.files).not.toContain("shared");
    expect(packageJson.keywords).toContain("trailstep-workflow");
    expect(packageJson.trailstep?.workflows).toEqual({
      agentCell: "./dist/index.js#agentCell",
      orchestrator: "./dist/index.js#orchestrator",
      takeItAway: "./dist/index.js#takeItAway",
      grillItAway: "./dist/index.js#grillItAway",
      architectureCharter: "./dist/index.js#architectureCharter",
      projectReview: "./dist/index.js#projectReview",
      retro: "./dist/index.js#retro",
      validation: "./dist/index.js#validation",
      implementationLoop: "./dist/index.js#implementationLoop",
    });
    expect(packageJson.trailstep?.cleaners).toEqual({
      worktrees: "./dist/index.js#worktreesCleaner",
    });
    expect(readme).toMatch(/public/i);
    expect(readme).toMatch(/reusable/i);
    expect(readme).toMatch(/general-purpose/i);
    expect(readme).toContain("@mountain/flows#agentCell");
    expect(readme).toContain("@mountain/flows#orchestrator");
    expect(readme).toContain("@mountain/flows#takeItAway");
    expect(readme).toContain("@mountain/flows#grillItAway");
    expect(readme).toContain("@mountain/flows#projectReview");
    expect(readme).toContain("@mountain/flows#retro");
    expect(readme).toContain("@mountain/flows#validation");
    expect(readme).toContain("@mountain/flows#implementationLoop");
    expect(readme).toContain("@mountain/flows#worktrees");
    expect(readme).toContain("trailstep.cleaners");
    expect(readme).not.toMatch(/^- `worktrees`:/m);
    expect(readme).not.toContain("@mountain/flows#delegate");

    const forbiddenPublicPhraseSources = [
      ["Per", "sonal collection"],
      ["per", "sonal workflows"],
      ["pri", "vate workflows"],
      ["lo", "cal-only"],
      ["daily", "Note"],
    ];
    const publicFacingText = `${JSON.stringify(packageJson)}\n${readme}`;
    for (const forbiddenPhraseSource of forbiddenPublicPhraseSources) {
      expect(publicFacingText).not.toMatch(new RegExp(forbiddenPhraseSource.join(""), "i"));
    }

    const readmeWorkflowNames = Array.from(readme.matchAll(/^- `([^`]+)`:/gm), ([, name]) =>
      String(name),
    );
    const exportedWorkflowNames = Array.from(
      indexSource.matchAll(/export \{([\s\S]*?)\} from/g),
      ([, names]) => String(names),
    )
      .flatMap((names) => names.split(","))
      .map((name) => name.trim())
      // `workflows` is the declared routing manifest, not a workflow; the
      // README documents it under "Declared routing" instead of the workflow list.
      // `worktreesCleaner` is the storage-cleaner export; the README documents
      // it under the non-workflow "Storage cleaner" section instead.
      .filter((name) => name !== "workflows")
      .filter((name) => name !== "worktreesCleaner")
      .filter(Boolean);
    expect([...readmeWorkflowNames].sort()).toEqual([...exportedWorkflowNames].sort());
  });

  it("ships workflows only: no recommendedConfig and docs describe role resolution", async () => {
    const packageJson = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    ) as {
      trailstep?: {
        recommendedConfig?: unknown;
      };
    };
    const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");

    // OI-007: @mountain/flows ships workflows only, so the manifest must not
    // declare a recommendedConfig (the absence is owned here, not by the
    // positioning test above).
    expect(packageJson.trailstep?.recommendedConfig).toBeUndefined();

    expect(readme).toMatch(/\bworkflows only\b/i);
    expect(readme).toMatch(/no (?:agent )?presets/i);
    expect(readme).toMatch(/\bagents\.default\b/);
    expect(readme).toMatch(/\bworkflow role mappings?\b/i);
    expect(readme).not.toMatch(/\bships (?:agent )?presets?\b/i);
  });
});
