import { homedir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CliUsageError } from "../../command-contract/command-contract.js";
import {
  GLOBAL_REGISTRY_SCOPES,
  isTrailStepScope,
  PROJECT_REGISTRATION_CHECK_SCOPES,
  PROJECT_REGISTRY_SCOPES,
  parseOptionalTrailStepScope,
  parseTrailStepScope,
  SCOPE_CHOICES,
  SCOPE_SOURCE_REPORT_ORDER,
  SCOPES_BY_PRECEDENCE,
  SCOPES_FOR_SCAN,
  scopeHomeDir,
  scopeLayout,
  trailStepSkillInstallTargetForScope,
} from "./scope-layout.js";

describe("scopeLayout", () => {
  const location = { projectRoot: "/repo", homeDir: "/home/user" };

  it("derives project and local config/package roots from projectRoot", () => {
    expect(scopeLayout("project", location)).toEqual({
      scope: "project",
      configDirectory: join("/repo", ".trailstep"),
      configPath: join("/repo", ".trailstep", "config.json"),
      packageInstallRoot: "/repo",
      packageManifestPath: join("/repo", "package.json"),
      packageSaveType: "devDependencies",
      skillInstallTarget: "project",
      scopeRoot: "/repo",
    });
    expect(scopeLayout("local", location)).toEqual({
      scope: "local",
      configDirectory: join("/repo", ".trailstep"),
      configPath: join("/repo", ".trailstep", "config-local.json"),
      packageInstallRoot: "/repo",
      packageManifestPath: join("/repo", "package.json"),
      packageSaveType: "devDependencies",
      skillInstallTarget: "project",
      scopeRoot: "/repo",
    });
  });

  it("derives the global config and package manifest root from homeDir", () => {
    expect(scopeLayout("global", location)).toEqual({
      scope: "global",
      configDirectory: join("/home/user", ".trailstep"),
      configPath: join("/home/user", ".trailstep", "config.json"),
      packageInstallRoot: join("/home/user", ".trailstep", "packages"),
      packageManifestPath: join("/home/user", ".trailstep", "packages", "package.json"),
      packageSaveType: "dependencies",
      skillInstallTarget: "user",
      scopeRoot: "/home/user",
    });
  });

  it("falls back to the ambient home directory only through the layout home owner", () => {
    expect(scopeHomeDir({ homeDir: "/injected" })).toBe("/injected");
    expect(scopeHomeDir()).toBe(homedir());
    expect(scopeLayout("global", { projectRoot: "/repo" }).scopeRoot).toBe(homedir());
  });

  it("maps scopes to skill install targets", () => {
    expect(trailStepSkillInstallTargetForScope("local")).toBe("project");
    expect(trailStepSkillInstallTargetForScope("project")).toBe("project");
    expect(trailStepSkillInstallTargetForScope("global")).toBe("user");
  });
});

describe("scope orderings", () => {
  it("pins each named ordering explicitly", () => {
    expect(SCOPES_BY_PRECEDENCE).toEqual(["global", "project", "local"]);
    expect(SCOPES_FOR_SCAN).toEqual(["local", "project", "global"]);
    expect(SCOPE_CHOICES).toEqual(["local", "project", "global"]);
    expect(SCOPE_SOURCE_REPORT_ORDER).toEqual(["project", "local", "global"]);
    expect(PROJECT_REGISTRY_SCOPES).toEqual(["local", "project"]);
    expect(GLOBAL_REGISTRY_SCOPES).toEqual(["global"]);
    expect(PROJECT_REGISTRATION_CHECK_SCOPES).toEqual(["project", "local"]);
  });
});

describe("scope parsing", () => {
  it("validates scopes and reports command-labelled usage errors", () => {
    expect(isTrailStepScope("global")).toBe(true);
    expect(isTrailStepScope("bogus")).toBe(false);
    expect(parseTrailStepScope("project", { commandLabel: "trailstep add" })).toBe("project");
    expect(
      parseOptionalTrailStepScope(undefined, { commandLabel: "trailstep add" }),
    ).toBeUndefined();
    expect(parseOptionalTrailStepScope("local", { commandLabel: "trailstep add" })).toBe("local");
    expect(() => parseTrailStepScope("bogus", { commandLabel: "trailstep providers" })).toThrow(
      new CliUsageError(
        "trailstep providers requires --scope local, --scope project, or --scope global.",
      ),
    );
  });
});
