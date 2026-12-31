import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

describe("public package positioning", () => {
  it("frames @mountain/flows as a public reusable workflow package with docs matching exports", async () => {
    const packageJson = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    ) as {
      name?: string;
      description?: string;
      license?: string;
      repository?: { type?: string; url?: string };
      bugs?: { url?: string };
      homepage?: string;
      publishConfig?: { access?: string };
      files?: string[];
      keywords?: string[];
      trailstep?: {
        workflows?: Record<string, string>;
      };
    };
    const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
    const indexSource = await readFile(new URL("./index.ts", import.meta.url), "utf8");

    expect(packageJson.name).toBe("@mountain/flows");
    expect(packageJson[["pri", "vate"].join("") as keyof typeof packageJson]).not.toBe(true);
    expect(packageJson.description).toMatch(/public|reusable|general-purpose/i);
    expect(packageJson.license).toBe("Apache-2.0");
    expect(packageJson.repository).toEqual({
      type: "git",
      url: "git+ssh://git@github.com/chily-john/trailstep.git",
    });
    expect(packageJson.bugs?.url).toBe("https://github.com/chily-john/trailstep/issues");
    expect(packageJson.homepage).toBe("https://github.com/chily-john/trailstep#readme");
    expect(packageJson.publishConfig?.access).toBe("public");
    expect(packageJson.files).toEqual(expect.arrayContaining(["dist", "README.md", "LICENSE"]));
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
      .filter((name) => name !== "workflows")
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
