import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpProject } from "@trailstep/trailtest";

import { describe, expect, it } from "vitest";

import { parseCommand, validateGenericCommand } from "../command-checks/command-checks.js";
import { loadVerificationContract, synthesizeFallbackCommand } from "./load.js";
import type {
  ResolvedVerificationContract,
  VerificationContractFailure,
} from "./verification-contract.js";

const STEP_ID = "load-charter";

async function writeFileAt(root: string, relativePath: string, content: string): Promise<void> {
  const target = join(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

async function writeContract(root: string, document: unknown): Promise<void> {
  await writeFileAt(root, ".mountain/verification.json", JSON.stringify(document));
}

async function writePackageJson(root: string, document: unknown): Promise<void> {
  await writeFileAt(root, "package.json", JSON.stringify(document));
}

function validDocument(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    commands: {
      edit: "pnpm lint",
      focusedTests: "pnpm --filter @mountain/flows test:fast",
      fullGate: "pnpm verify",
      realSurface: "pnpm smoke:surface",
      generatedSync: "pnpm arch:sync",
    },
    guidance: "Use focused test variants for local loops.",
  };
}

async function expectFailure(root: string): Promise<VerificationContractFailure> {
  const result = await loadVerificationContract({ projectDirectory: root, stepId: STEP_ID });
  expect(result.ok).toBe(false);
  if (result.ok) {
    throw new Error("expected verification contract loading to fail");
  }
  return result.failure;
}

describe("loadVerificationContract", () => {
  it("loads a declared .mountain/verification.json as source file", async () => {
    const root = tmpProject("trailstep-verification-file-");
    await writeContract(root, validDocument());

    const result = await loadVerificationContract({ projectDirectory: root, stepId: STEP_ID });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const contract: ResolvedVerificationContract = result.contract;
    expect(contract).toEqual({
      schemaVersion: 1,
      source: "file",
      commands: validDocument().commands,
      guidance: "Use focused test variants for local loops.",
    });
  });

  it("fails closed for malformed JSON and non-object contract files", async () => {
    const malformedRoot = tmpProject("trailstep-verification-malformed-");
    await writeFileAt(malformedRoot, ".mountain/verification.json", "{ not json");
    const malformed = await expectFailure(malformedRoot);
    expect(malformed.code).toBe("verification_contract_invalid");
    expect(malformed.details).toMatchObject({
      path: ".mountain/verification.json",
      stepId: STEP_ID,
      reason: "malformed_json",
    });

    for (const value of [null, [], "contract"]) {
      const root = tmpProject("trailstep-verification-non-object-");
      await writeContract(root, value);
      const failure = await expectFailure(root);
      expect(failure.code).toBe("verification_contract_invalid");
      expect(failure.details).toMatchObject({ stepId: STEP_ID, reason: "not_an_object" });
    }
  });

  it("fails closed with unsupported_version for another numeric schemaVersion", async () => {
    const root = tmpProject("trailstep-verification-version-");
    await writeContract(root, { ...validDocument(), schemaVersion: 3 });
    const failure = await expectFailure(root);
    expect(failure.code).toBe("verification_contract_unsupported_version");
    expect(failure.details).toMatchObject({
      path: ".mountain/verification.json",
      stepId: STEP_ID,
      field: "schemaVersion",
      schemaVersion: 3,
      supportedVersions: [1],
    });
  });

  it("falls back to generic root package.json scripts and inverts the chosen order", async () => {
    const root = tmpProject("trailstep-verification-fallback-");
    await writePackageJson(root, {
      scripts: {
        "verify:quick": "biome check .",
        "test:fast": "vitest run",
        verify: "full gate",
        smoke: "smoke check",
        "generated:check": "generated check",
      },
    });

    const result = await loadVerificationContract({ projectDirectory: root, stepId: STEP_ID });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.contract.source).toBe("package_json_fallback");
    expect(result.contract.commands).toEqual({
      edit: "pnpm run verify:quick",
      focusedTests: "pnpm run test:fast",
      fullGate: "pnpm run verify",
      realSurface: "pnpm run smoke",
      generatedSync: "pnpm run generated:check",
    });
    expect(result.contract.guidance).toBeUndefined();
  });

  it("uses later fallback candidates and never hardcodes TrailStep commands", async () => {
    const laterRoot = tmpProject("trailstep-verification-fallback-later-");
    await writePackageJson(laterRoot, {
      scripts: { lint: "biome check .", test: "vitest run", "test:e2e": "vitest e2e" },
    });
    const later = await loadVerificationContract({
      projectDirectory: laterRoot,
      stepId: STEP_ID,
    });
    expect(later.ok).toBe(true);
    if (later.ok) {
      expect(later.contract.source).toBe("package_json_fallback");
      expect(later.contract.commands).toEqual({
        edit: "pnpm run lint",
        focusedTests: "pnpm run test",
        fullGate: "pnpm run test",
        realSurface: "pnpm run test:e2e",
      });
    }

    const buildRoot = tmpProject("trailstep-verification-fallback-build-");
    await writePackageJson(buildRoot, { scripts: { typecheck: "tsc", build: "vite build" } });
    const buildFallback = await loadVerificationContract({
      projectDirectory: buildRoot,
      stepId: STEP_ID,
    });
    expect(buildFallback.ok).toBe(true);
    if (buildFallback.ok) {
      expect(buildFallback.contract.source).toBe("package_json_fallback");
      expect(buildFallback.contract.commands).toEqual({
        edit: "pnpm run typecheck",
      });
      expect(buildFallback.contract.commands.realSurface).toBeUndefined();
      expect(JSON.stringify(buildFallback.contract)).not.toContain("pnpm run build");
      expect(JSON.stringify(buildFallback.contract)).not.toContain("arch:check");
      expect(JSON.stringify(buildFallback.contract)).not.toContain("pack:consumer:check");
    }
  });

  it("still accepts an explicit file contract whose realSurface command runs a build", async () => {
    const root = tmpProject("trailstep-verification-explicit-build-");
    await writeContract(root, {
      ...validDocument(),
      commands: {
        ...(validDocument().commands as Record<string, string>),
        realSurface: "pnpm build",
      },
    });
    const result = await loadVerificationContract({ projectDirectory: root, stepId: STEP_ID });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.contract.source).toBe("file");
      expect(result.contract.commands.realSurface).toBe("pnpm build");
    }
  });

  it("resolves source none when package.json is absent, malformed, or has no matching scripts", async () => {
    const absent = await loadVerificationContract({
      projectDirectory: tmpProject("trailstep-verification-absent-"),
      stepId: STEP_ID,
    });
    expect(absent.ok).toBe(true);

    const malformedRoot = tmpProject("trailstep-verification-pkg-malformed-");
    await writeFileAt(malformedRoot, "package.json", "{ not json");
    const malformed = await loadVerificationContract({
      projectDirectory: malformedRoot,
      stepId: STEP_ID,
    });

    const noScriptsRoot = tmpProject("trailstep-verification-pkg-no-scripts-");
    await writePackageJson(noScriptsRoot, { name: "fixture" });
    const noScripts = await loadVerificationContract({
      projectDirectory: noScriptsRoot,
      stepId: STEP_ID,
    });

    const noMatchesRoot = tmpProject("trailstep-verification-pkg-no-matches-");
    await writePackageJson(noMatchesRoot, { scripts: { deploy: "ship it" } });
    const noMatches = await loadVerificationContract({
      projectDirectory: noMatchesRoot,
      stepId: STEP_ID,
    });

    const undefinedProject = await loadVerificationContract({
      projectDirectory: undefined,
      stepId: STEP_ID,
    });

    for (const result of [absent, malformed, noScripts, noMatches, undefinedProject]) {
      expect(result.ok).toBe(true);
      if (!result.ok) {
        continue;
      }
      expect(result.contract.source).toBe("none");
      expect(result.contract.commands).toEqual({});
      expect(result.contract.guidance).toContain("No .mountain/verification.json");
    }
  });

  it("drops synthesized fallback candidates that fail the shared command rules", async () => {
    expect(synthesizeFallbackCommand("verify:quick")).toBe("pnpm run verify:quick");
    for (const invalidName of [
      "",
      "lint rm",
      "lint;rm",
      "lint|tee",
      "lint\nrm",
      "lint`id`",
      "lint$(id)",
      "a".repeat(1_001),
    ]) {
      expect(synthesizeFallbackCommand(invalidName), JSON.stringify(invalidName)).toBeUndefined();
    }
  });

  it("accepts TrailStep's committed .mountain/verification.json with real root scripts", async () => {
    const repoRoot = fileURLToPath(new URL("../../../../../", import.meta.url));
    const result = await loadVerificationContract({ projectDirectory: repoRoot, stepId: STEP_ID });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.contract.source).toBe("file");
    expect(result.contract.commands).toEqual({
      edit: "pnpm lint",
      focusedTests: "pnpm --filter @mountain/flows test:fast",
      fullGate: "pnpm verify",
      realSurface: "pnpm smoke:surface",
      generatedSync: "pnpm arch:sync",
    });
    expect(result.contract.guidance).toContain("pnpm --filter <pkg> test:fast");
    expect(result.contract.guidance).toContain("pnpm exec vitest run <file>");
    expect(result.contract.guidance).toContain("read-only drift check");
    expect(result.contract.guidance).toContain("REGENERATE command");
    expect(result.contract.guidance).toContain("real-surface smoke suite");
    expect(result.contract.guidance).toContain("self-contained");
    expect(result.contract.guidance).toContain("prior `pnpm build`");
    expect(result.contract.guidance).toContain("pnpm run pack:consumer:check");

    const rootPackage = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    const flowsPackage = JSON.parse(
      await readFile(join(repoRoot, "mountain/flows/package.json"), "utf8"),
    ) as { scripts?: Record<string, string> };
    for (const scriptName of [
      "lint",
      "verify",
      "build",
      "arch:check",
      "arch:sync",
      "pack:consumer:check",
    ]) {
      expect(typeof rootPackage.scripts?.[scriptName], scriptName).toBe("string");
    }
    expect(typeof flowsPackage.scripts?.["test:fast"]).toBe("string");

    for (const command of Object.values(result.contract.commands)) {
      expect(typeof command).toBe("string");
      const parsed = parseCommand(String(command));
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(validateGenericCommand(parsed.argv)).toEqual({ ok: true });
      }
    }
  });
});
