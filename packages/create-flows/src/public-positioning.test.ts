import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

describe("public package positioning", () => {
  it("frames @trailstep/create-flows as a public reusable workflow package with docs matching exports", async () => {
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
        recommendedConfig?: Record<string, unknown>;
      };
    };
    const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
    const indexSource = await readFile(new URL("./index.ts", import.meta.url), "utf8");

    expect(packageJson.name).toBe("@trailstep/create-flows");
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
      takeItAway: "./dist/index.js#takeItAway",
      grillItAway: "./dist/index.js#grillItAway",
      architectureCharter: "./dist/index.js#architectureCharter",
    });
    expect(packageJson.trailstep?.recommendedConfig).toBeUndefined();

    expect(readme).toMatch(/public/i);
    expect(readme).toMatch(/reusable/i);
    expect(readme).toMatch(/general-purpose/i);
    expect(readme).toContain("@trailstep/create-flows#takeItAway");
    expect(readme).toContain("@trailstep/create-flows#grillItAway");
    expect(readme).not.toContain("@trailstep/create-flows#delegate");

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

  it("defines every recommended workflow agent ref in the package agent pool", async () => {
    const packageJson = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    ) as {
      trailstep?: {
        recommendedConfig?: {
          agents?: Record<string, readonly unknown[]>;
          workflows?: Record<string, { agents?: Record<string, readonly unknown[]> }>;
        };
      };
    };
    const recommendedConfig = packageJson.trailstep?.recommendedConfig;
    if (recommendedConfig === undefined) {
      return;
    }

    const definedAgents = new Set(Object.keys(recommendedConfig.agents ?? {}));
    const unknownRefs = Object.entries(recommendedConfig.workflows ?? {}).flatMap(
      ([workflowId, workflow]) =>
        Object.entries(workflow.agents ?? {}).flatMap(([roleName, targets]) =>
          targets.flatMap((target, index) => {
            if (typeof target !== "object" || target === null || !("ref" in target)) {
              return [];
            }
            const ref = target.ref;
            return typeof ref === "string" && !definedAgents.has(ref)
              ? [`workflows.${workflowId}.agents.${roleName}[${index}].ref -> ${ref}`]
              : [];
          }),
        ),
    );

    expect(unknownRefs).toEqual([]);
  });
});
