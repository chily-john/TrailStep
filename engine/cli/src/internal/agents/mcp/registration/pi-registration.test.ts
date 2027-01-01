import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { GENERIC_MCP_TOOL_NAMES, MCP_SERVER_DESCRIPTION } from "@trailstep/mcp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { TrailStepCliIo } from "../../../command-contract/command-contract.js";
import { mcpServerNameForScope } from "../invocation/invocation.js";
import {
  buildPiMcpServerEntry,
  formatPiManualCommand,
  PI_MCP_SERVER_DESCRIPTION,
  resolvePiMcpConfigPath,
  writePiMcpServerEntry,
} from "./pi-registration.js";
import { offerMcpRegistration } from "./registration.js";
import type {
  McpRegistrationSpawnRequest,
  McpRegistrationSpawnResult,
} from "./registration.types.js";

const NODE_BINARY = "/abs/node";
const CLI_ENTRY = "/abs/cli.js";

function recordingIo(): { lines: string[]; io: TrailStepCliIo } {
  const lines: string[] = [];
  return {
    lines,
    io: {
      writeLine: (line: string) => {
        lines.push(line);
      },
      writeError: (line: string) => {
        lines.push(line);
      },
    },
  };
}

function captureRunner(): {
  requests: McpRegistrationSpawnRequest[];
  runner: (request: McpRegistrationSpawnRequest) => Promise<McpRegistrationSpawnResult>;
} {
  const requests: McpRegistrationSpawnRequest[] = [];
  return {
    requests,
    runner: async (request) => {
      requests.push(request);
      return { exitCode: 0, stderr: "", stdout: "" };
    },
  };
}

describe("pi mcp registration", () => {
  let projectDir: string;
  let userAgentDir: string;

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), "trst-pi-mcp-"));
    userAgentDir = await mkdtemp(join(tmpdir(), "trst-pi-mcp-user-"));
  });

  afterEach(async () => {
    await rm(projectDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rm(userAgentDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("writes the full pi entry for project scope", async () => {
    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("registered");
    const configPath = join(projectDir, ".pi", "mcp.json");
    expect(result.configPath).toBe(configPath);

    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.mcpServers.trailstep).toEqual({
      command: NODE_BINARY,
      args: [CLI_ENTRY, "mcp", "--project", projectDir],
      env: { TRAILSTEP_CLI_ENTRY: CLI_ENTRY },
      exposure: "codemode",
      toolExposure: {
        trst_list_workflows: "direct",
        trst_describe_workflow: "direct",
        trst_run_workflow: "direct",
        trst_list_runs: "direct",
        trst_watch: "direct",
        trst_answer: "direct",
        trst_resume: "direct",
      },
      description: PI_MCP_SERVER_DESCRIPTION,
    });
  });

  it("points at the instructions resource in the pi server description", () => {
    expect(PI_MCP_SERVER_DESCRIPTION).toContain("trailstep://instructions");
  });

  it("derives pi direct tools and description from the shared MCP generic tool contract", () => {
    const entry = buildPiMcpServerEntry({
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });
    expect(Object.keys(entry.toolExposure).sort()).toEqual([...GENERIC_MCP_TOOL_NAMES].sort());
    expect(entry.description).toBe(MCP_SERVER_DESCRIPTION);
    expect(PI_MCP_SERVER_DESCRIPTION).toBe(MCP_SERVER_DESCRIPTION);
  });

  it("uses the same project path for local scope", async () => {
    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "local",
      serverName: mcpServerNameForScope("local"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("registered");
    expect(result.configPath).toBe(join(projectDir, ".pi", "mcp.json"));
    expect(result.configPath).toBe(
      resolvePiMcpConfigPath({ env: {}, projectDir, scope: "project" }),
    );
  });

  it("writes the user-level file for global scope without pinning --project", async () => {
    const result = await writePiMcpServerEntry({
      projectDir,
      scope: "global",
      serverName: mcpServerNameForScope("global"),
      serverCommand: { command: NODE_BINARY, args: [CLI_ENTRY, "mcp"] },
      cliEntryPath: CLI_ENTRY,
      env: { PI_CODING_AGENT_DIR: userAgentDir },
    });

    expect(result.status).toBe("registered");
    expect(result.configPath).toBe(join(userAgentDir, "mcp.json"));
    expect(result.serverName).toBe("trailstep-global");

    const parsed = JSON.parse(await readFile(result.configPath, "utf8")) as {
      mcpServers: Record<string, { args: string[] }>;
    };
    expect(parsed.mcpServers["trailstep-global"]?.args).toEqual([CLI_ENTRY, "mcp"]);
    expect(parsed.mcpServers["trailstep-global"]?.args).not.toContain("--project");
  });

  it("honors PI_CODING_AGENT_DIR for the user-level directory", async () => {
    const withOverride = resolvePiMcpConfigPath({
      projectDir,
      scope: "global",
      env: { PI_CODING_AGENT_DIR: userAgentDir },
    });
    expect(withOverride).toBe(join(userAgentDir, "mcp.json"));

    const withoutOverride = resolvePiMcpConfigPath({
      projectDir,
      scope: "global",
      env: {},
    });
    expect(withoutOverride).toBe(join(homedir(), ".pi", "agent", "mcp.json"));
  });

  it("resolves global pi config under an injected homeDir with env override precedence", () => {
    const tempHome = join(projectDir, "home");
    expect(
      resolvePiMcpConfigPath({ projectDir, scope: "global", homeDir: tempHome, env: {} }),
    ).toBe(join(tempHome, ".pi", "agent", "mcp.json"));
    expect(
      resolvePiMcpConfigPath({
        projectDir,
        scope: "global",
        homeDir: tempHome,
        env: { PI_CODING_AGENT_DIR: userAgentDir },
      }),
    ).toBe(join(userAgentDir, "mcp.json"));
    expect(
      resolvePiMcpConfigPath({
        projectDir,
        scope: "global",
        homeDir: tempHome,
        env: { PI_CODING_AGENT_DIR: "   " },
      }),
    ).toBe(join(tempHome, ".pi", "agent", "mcp.json"));
  });

  it("writes global pi config under an injected homeDir and not the ambient home", async () => {
    const tempHome = join(projectDir, "home");
    const result = await writePiMcpServerEntry({
      projectDir,
      scope: "global",
      homeDir: tempHome,
      serverName: mcpServerNameForScope("global"),
      serverCommand: { command: NODE_BINARY, args: [CLI_ENTRY, "mcp"] },
      cliEntryPath: CLI_ENTRY,
      env: {},
    });

    expect(result.status).toBe("registered");
    expect(result.configPath).toBe(join(tempHome, ".pi", "agent", "mcp.json"));
    const parsed = JSON.parse(await readFile(result.configPath, "utf8")) as {
      mcpServers: Record<string, { args: string[] }>;
    };
    expect(parsed.mcpServers["trailstep-global"]?.args).toEqual([CLI_ENTRY, "mcp"]);
    await expect(stat(join(homedir(), ".pi", "agent", "mcp.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("lets PI_CODING_AGENT_DIR win over an injected homeDir for global pi config", async () => {
    const tempHome = join(projectDir, "home");
    const result = await writePiMcpServerEntry({
      projectDir,
      scope: "global",
      homeDir: tempHome,
      serverName: mcpServerNameForScope("global"),
      serverCommand: { command: NODE_BINARY, args: [CLI_ENTRY, "mcp"] },
      cliEntryPath: CLI_ENTRY,
      env: { PI_CODING_AGENT_DIR: userAgentDir },
    });

    expect(result.status).toBe("registered");
    expect(result.configPath).toBe(join(userAgentDir, "mcp.json"));
    await expect(stat(join(tempHome, ".pi", "agent", "mcp.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("preserves other servers and unknown top-level keys", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify(
        {
          autoEnableCodemode: true,
          mcpServers: {
            other: { command: "other-bin", args: ["serve"] },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("registered");
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      autoEnableCodemode: boolean;
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.autoEnableCodemode).toBe(true);
    expect(parsed.mcpServers.other).toEqual({ command: "other-bin", args: ["serve"] });
    expect(parsed.mcpServers.trailstep?.exposure).toBe("codemode");
  });

  it("is idempotent: writing twice yields identical content", async () => {
    const request = {
      projectDir,
      scope: "project" as const,
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
      env: {},
    };

    expect((await writePiMcpServerEntry(request)).status).toBe("registered");
    const first = await readFile(join(projectDir, ".pi", "mcp.json"), "utf8");
    expect((await writePiMcpServerEntry(request)).status).toBe("registered");
    const second = await readFile(join(projectDir, ".pi", "mcp.json"), "utf8");

    expect(second).toBe(first);
  });

  it("updates the entry in place when the launch matches but the exposure differs", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          trailstep: {
            command: NODE_BINARY,
            args: [CLI_ENTRY, "mcp", "--project", projectDir],
            env: { TRAILSTEP_CLI_ENTRY: CLI_ENTRY },
            exposure: "direct",
            toolExposure: { trst_run_workflow: "direct" },
            description: "legacy",
          },
        },
      }),
      "utf8",
    );

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("updated");
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      mcpServers: Record<string, { exposure?: string; toolExposure?: Record<string, string> }>;
    };
    expect(parsed.mcpServers.trailstep?.exposure).toBe("codemode");
    expect(parsed.mcpServers.trailstep?.toolExposure?.trst_run_workflow).toBe("direct");
  });

  it("updates a bare trailstep shim entry with TRAILSTEP_CLI_ENTRY to the explicit interpreter launch", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          trailstep: {
            command: "trailstep",
            args: ["mcp", "--project", projectDir],
            env: { TRAILSTEP_CLI_ENTRY: CLI_ENTRY },
            exposure: "codemode",
            toolExposure: {
              trst_list_workflows: "direct",
              trst_describe_workflow: "direct",
              trst_run_workflow: "direct",
              trst_list_runs: "direct",
              trst_watch: "direct",
              trst_answer: "direct",
              trst_resume: "direct",
            },
            description: PI_MCP_SERVER_DESCRIPTION,
          },
        },
      }),
      "utf8",
    );

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("updated");
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      mcpServers: Record<string, { command?: string }>;
    };
    expect(parsed.mcpServers.trailstep?.command).toBe(NODE_BINARY);
  });

  it("refuses when the shim entry resolves to a different CLI entry", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          trailstep: {
            command: "trailstep",
            args: ["mcp", "--project", projectDir],
            env: { TRAILSTEP_CLI_ENTRY: "/other/cli.js" },
            exposure: "codemode",
            toolExposure: {
              trst_list_workflows: "direct",
              trst_describe_workflow: "direct",
              trst_run_workflow: "direct",
              trst_list_runs: "direct",
              trst_watch: "direct",
              trst_answer: "direct",
              trst_resume: "direct",
            },
            description: PI_MCP_SERVER_DESCRIPTION,
          },
        },
      }),
      "utf8",
    );

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("existing");
  });

  it("does not clobber an existing entry with a different command and reports it", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          trailstep: { command: "/other/node", args: ["/other/cli.js", "mcp"] },
        },
      }),
      "utf8",
    );

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("existing");
    expect(result.reason).toContain("differently-configured");
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      mcpServers: Record<string, { command: string }>;
    };
    expect(parsed.mcpServers.trailstep?.command).toBe("/other/node");
  });

  it("reconciles a stale TrailStep node entry from an old global install and preserves non-managed fields", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    const oldGlobalEntry = "/old/.local/lib/node_modules/@trailstep/cli/dist/index.js";
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify(
        {
          autoEnableCodemode: true,
          mcpServers: {
            other: { command: "other-bin", args: ["serve"] },
            trailstep: {
              command: "/old/bin/node",
              args: [oldGlobalEntry, "mcp"],
              env: { TRAILSTEP_CLI_ENTRY: oldGlobalEntry, EXTRA_VAR: "keep" },
              exposure: "direct",
              toolExposure: { trst_run_workflow: "direct" },
              description: "legacy description",
              timeout: 30,
              cwd: "/stale/cwd",
              enabled: true,
              customPiField: { nested: true },
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("updated");
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      autoEnableCodemode: boolean;
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.autoEnableCodemode).toBe(true);
    expect(parsed.mcpServers.other).toEqual({ command: "other-bin", args: ["serve"] });
    expect(parsed.mcpServers.trailstep).toMatchObject({
      command: NODE_BINARY,
      args: [CLI_ENTRY, "mcp", "--project", projectDir],
      env: { TRAILSTEP_CLI_ENTRY: CLI_ENTRY, EXTRA_VAR: "keep" },
      exposure: "codemode",
      description: PI_MCP_SERVER_DESCRIPTION,
      timeout: 30,
      cwd: "/stale/cwd",
      enabled: true,
      customPiField: { nested: true },
    });
    expect(parsed.mcpServers.trailstep?.toolExposure).toEqual(
      Object.fromEntries(GENERIC_MCP_TOOL_NAMES.map((name) => [name, "direct"])),
    );
  });

  it("reconciles a stale bare trailstep shim with an old TrailStep CLI entry", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    const oldGlobalEntry = "/old/.local/lib/node_modules/@trailstep/cli/dist/index.js";
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          trailstep: {
            command: "trailstep",
            args: ["mcp", "--project", projectDir],
            env: { TRAILSTEP_CLI_ENTRY: oldGlobalEntry },
            exposure: "direct",
            toolExposure: { trst_run_workflow: "direct" },
            description: "legacy description",
          },
        },
      }),
      "utf8",
    );

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("updated");
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.mcpServers.trailstep).toMatchObject({
      command: NODE_BINARY,
      args: [CLI_ENTRY, "mcp", "--project", projectDir],
      env: { TRAILSTEP_CLI_ENTRY: CLI_ENTRY },
      exposure: "codemode",
      description: PI_MCP_SERVER_DESCRIPTION,
    });
    expect(Object.keys(parsed.mcpServers.trailstep?.toolExposure ?? {})).toHaveLength(
      GENERIC_MCP_TOOL_NAMES.length,
    );
  });

  it("reconciles a bare trailstep shim without TRAILSTEP_CLI_ENTRY", async () => {
    const configPath = join(userAgentDir, "mcp.json");
    await mkdir(userAgentDir, { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          "trailstep-global": {
            command: "trailstep",
            args: ["mcp"],
            exposure: "codemode",
            toolExposure: {},
            description: "legacy description",
          },
        },
      }),
      "utf8",
    );

    const result = await writePiMcpServerEntry({
      env: { PI_CODING_AGENT_DIR: userAgentDir },
      projectDir,
      scope: "global",
      serverName: mcpServerNameForScope("global"),
      serverCommand: { command: NODE_BINARY, args: [CLI_ENTRY, "mcp"] },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("updated");
    expect(result.configPath).toBe(configPath);
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.mcpServers["trailstep-global"]).toMatchObject({
      command: NODE_BINARY,
      args: [CLI_ENTRY, "mcp"],
      env: { TRAILSTEP_CLI_ENTRY: CLI_ENTRY },
    });
  });

  it("updates a same-launch entry missing discovery tools and with a stale description", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          trailstep: {
            command: NODE_BINARY,
            args: [CLI_ENTRY, "mcp", "--project", projectDir],
            env: { TRAILSTEP_CLI_ENTRY: CLI_ENTRY },
            exposure: "codemode",
            toolExposure: { trst_run_workflow: "direct" },
            description: "legacy description",
            timeout: 15,
          },
        },
      }),
      "utf8",
    );

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("updated");
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.mcpServers.trailstep?.description).toBe(PI_MCP_SERVER_DESCRIPTION);
    expect(Object.keys(parsed.mcpServers.trailstep?.toolExposure ?? {})).toHaveLength(
      GENERIC_MCP_TOOL_NAMES.length,
    );
    expect(parsed.mcpServers.trailstep?.timeout).toBe(15);
  });

  it("removes TRAILSTEP_CLI_ENTRY when the new launch has no env while preserving extra env", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    const oldGlobalEntry = "/old/.local/lib/node_modules/@trailstep/cli/dist/index.js";
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          trailstep: {
            command: "/old/bin/node",
            args: [oldGlobalEntry, "mcp"],
            env: { TRAILSTEP_CLI_ENTRY: oldGlobalEntry, EXTRA_VAR: "keep" },
            exposure: "direct",
            toolExposure: {},
            description: "legacy description",
          },
        },
      }),
      "utf8",
    );

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: { command: "trailstep", args: ["mcp", "--project", projectDir] },
    });

    expect(result.status).toBe("updated");
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      mcpServers: Record<string, { env?: Record<string, string> }>;
    };
    expect(parsed.mcpServers.trailstep?.env).toEqual({ EXTRA_VAR: "keep" });
  });

  it("is idempotent after reconciling a stale TrailStep entry", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    const oldGlobalEntry = "/old/.local/lib/node_modules/@trailstep/cli/dist/index.js";
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          trailstep: {
            command: "/old/bin/node",
            args: [oldGlobalEntry, "mcp"],
            env: { TRAILSTEP_CLI_ENTRY: oldGlobalEntry },
            exposure: "direct",
            toolExposure: {},
            description: "legacy description",
          },
        },
      }),
      "utf8",
    );

    const request = {
      projectDir,
      scope: "project" as const,
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
      env: {},
    };

    expect((await writePiMcpServerEntry(request)).status).toBe("updated");
    const first = await readFile(configPath, "utf8");
    expect((await writePiMcpServerEntry(request)).status).toBe("registered");
    const second = await readFile(configPath, "utf8");
    expect(second).toBe(first);
  });

  it("refuses a foreign interpreter launching /other/cli/dist/index.js", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    const original = JSON.stringify({
      mcpServers: {
        trailstep: {
          command: "/other/node",
          args: ["/other/cli/dist/index.js", "mcp"],
          env: { KEEP: "1" },
          cwd: "/my/cwd",
          exposure: "direct",
          toolExposure: {},
          description: "foreign app",
        },
      },
    });
    await writeFile(configPath, original, "utf8");

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("existing");
    expect(result.reason).toContain("differently-configured");
    expect(await readFile(configPath, "utf8")).toBe(original);
  });

  it("refuses a foreign trailstep shim pointing TRAILSTEP_CLI_ENTRY at /other/cli/dist/index.js", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    const original = JSON.stringify({
      mcpServers: {
        trailstep: {
          command: "trailstep",
          args: ["mcp"],
          env: { TRAILSTEP_CLI_ENTRY: "/other/cli/dist/index.js" },
          exposure: "codemode",
          toolExposure: {},
          description: PI_MCP_SERVER_DESCRIPTION,
        },
      },
    });
    await writeFile(configPath, original, "utf8");

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("existing");
    expect(result.reason).toContain("differently-configured");
    expect(await readFile(configPath, "utf8")).toBe(original);
  });

  it("reconciles a stale entry from a workspace engine/cli/dist/index.js layout", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    const workspaceEntry = "/repo/engine/cli/dist/index.js";
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          trailstep: {
            command: "/old/bin/node",
            args: [workspaceEntry, "mcp"],
            env: { TRAILSTEP_CLI_ENTRY: workspaceEntry, EXTRA_VAR: "keep" },
            exposure: "direct",
            toolExposure: {},
            description: "legacy description",
          },
        },
      }),
      "utf8",
    );

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("updated");
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.mcpServers.trailstep).toMatchObject({
      command: NODE_BINARY,
      args: [CLI_ENTRY, "mcp", "--project", projectDir],
      env: { TRAILSTEP_CLI_ENTRY: CLI_ENTRY, EXTRA_VAR: "keep" },
      exposure: "codemode",
      description: PI_MCP_SERVER_DESCRIPTION,
    });
  });

  it("returns updated when only the interpreter command changes", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          trailstep: {
            command: "/old/bin/node",
            args: [CLI_ENTRY, "mcp", "--project", projectDir],
            env: { TRAILSTEP_CLI_ENTRY: CLI_ENTRY, EXTRA_VAR: "keep" },
            exposure: "codemode",
            toolExposure: Object.fromEntries(
              GENERIC_MCP_TOOL_NAMES.map((name) => [name, "direct"]),
            ),
            description: PI_MCP_SERVER_DESCRIPTION,
          },
        },
      }),
      "utf8",
    );

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("updated");
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.mcpServers.trailstep).toMatchObject({
      command: NODE_BINARY,
      env: { TRAILSTEP_CLI_ENTRY: CLI_ENTRY, EXTRA_VAR: "keep" },
    });
  });

  it("returns updated when only the env changes and preserves unrelated env", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          trailstep: {
            command: NODE_BINARY,
            args: [CLI_ENTRY, "mcp", "--project", projectDir],
            env: { TRAILSTEP_CLI_ENTRY: "/wrong/wrong-entry.js", EXTRA_VAR: "keep" },
            exposure: "codemode",
            toolExposure: Object.fromEntries(
              GENERIC_MCP_TOOL_NAMES.map((name) => [name, "direct"]),
            ),
            description: PI_MCP_SERVER_DESCRIPTION,
          },
        },
      }),
      "utf8",
    );

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("updated");
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.mcpServers.trailstep).toMatchObject({
      command: NODE_BINARY,
      env: { TRAILSTEP_CLI_ENTRY: CLI_ENTRY, EXTRA_VAR: "keep" },
    });
  });

  it("does not rewrite a semantically equal entry with different formatting and key order", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    const reversedTools = Object.fromEntries(
      [...GENERIC_MCP_TOOL_NAMES].reverse().map((name) => [name, "direct"]),
    );
    const original = `{"mcpServers":{"trailstep":{"description":${JSON.stringify(PI_MCP_SERVER_DESCRIPTION)},"toolExposure":${JSON.stringify(reversedTools)},"exposure":"codemode","env":{"TRAILSTEP_CLI_ENTRY":${JSON.stringify(CLI_ENTRY)}},"args":${JSON.stringify([CLI_ENTRY, "mcp", "--project", projectDir])},"command":${JSON.stringify(NODE_BINARY)}}}}`;
    await writeFile(configPath, original, "utf8");
    const oldTime = new Date("2020-01-01T00:00:00.000Z");
    await utimes(configPath, oldTime, oldTime);
    const beforeStat = await stat(configPath);

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("registered");
    expect(await readFile(configPath, "utf8")).toBe(original);
    expect((await stat(configPath)).mtimeMs).toBe(beforeStat.mtimeMs);
  });

  it("refuses a managed entry with malformed array env without changing the file", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    const original = JSON.stringify({
      mcpServers: {
        trailstep: {
          command: NODE_BINARY,
          args: [CLI_ENTRY, "mcp", "--project", projectDir],
          env: ["EXTRA=1"],
          exposure: "codemode",
          toolExposure: Object.fromEntries(GENERIC_MCP_TOOL_NAMES.map((name) => [name, "direct"])),
          description: PI_MCP_SERVER_DESCRIPTION,
        },
      },
    });
    await writeFile(configPath, original, "utf8");

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("existing");
    expect(result.reason).toContain("malformed");
    expect(result.reason).toContain("env");
    expect(await readFile(configPath, "utf8")).toBe(original);
  });

  it("reports malformed JSON instead of throwing", async () => {
    const configPath = join(projectDir, ".pi", "mcp.json");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(configPath, "{ not json", "utf8");

    const result = await writePiMcpServerEntry({
      env: {},
      projectDir,
      scope: "project",
      serverName: mcpServerNameForScope("project"),
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", projectDir],
      },
      cliEntryPath: CLI_ENTRY,
    });

    expect(result.status).toBe("failed");
    expect(result.reason).toContain("malformed JSON");
    expect(await readFile(configPath, "utf8")).toBe("{ not json");
  });
});

describe("pi mcp entry helpers", () => {
  it("omits env when the CLI entry path is unknown", () => {
    const entry = buildPiMcpServerEntry({
      serverCommand: { command: "trailstep", args: ["mcp"] },
    });
    expect(entry.env).toBeUndefined();
    expect(entry.exposure).toBe("codemode");
    expect(entry.toolExposure.trst_run_workflow).toBe("direct");
  });

  it("renders the pi-native manual command", () => {
    const command = formatPiManualCommand({
      serverCommand: {
        command: NODE_BINARY,
        args: [CLI_ENTRY, "mcp", "--project", "/abs/project"],
      },
      serverName: "trailstep",
    });
    expect(command).toBe(
      `pi mcp add trailstep -- ${NODE_BINARY} ${CLI_ENTRY} mcp --project /abs/project`,
    );
    expect(command).not.toContain("add-mcp");
  });
});

describe("offerMcpRegistration with pi detected", () => {
  let projectDir: string;

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), "trst-pi-mcp-"));
  });

  afterEach(async () => {
    await rm(projectDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("excludes pi from the add-mcp -a list and forwards the other detected agents", async () => {
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await mkdir(join(projectDir, ".claude"), { recursive: true });

    const capture = captureRunner();
    const { io } = recordingIo();
    const outcome = await offerMcpRegistration({
      projectDir,
      io,
      runner: capture.runner,
      scope: "project",
      prompts: { text: async () => "", select: async () => "", confirm: async () => true },
      addMcpEntryPath: "/abs/node_modules/add-mcp/bin.js",
      nodeBinaryPath: NODE_BINARY,
      cliEntryPath: CLI_ENTRY,
    });

    expect(outcome.status).toBe("registered");
    expect(outcome.piWriteStatus).toBe("registered");
    expect(outcome.agentTargets).toContain("pi");
    expect(capture.requests).toHaveLength(1);
    const args = capture.requests[0]?.args ?? [];
    expect(args).toContain("-a");
    expect(args).toContain("claude-code");
    expect(args).not.toContain("pi");
  });

  it("does not spawn add-mcp at all when pi is the only detected target", async () => {
    await mkdir(join(projectDir, ".pi"), { recursive: true });

    const capture = captureRunner();
    const { io } = recordingIo();
    const outcome = await offerMcpRegistration({
      projectDir,
      io,
      runner: capture.runner,
      scope: "project",
      prompts: { text: async () => "", select: async () => "", confirm: async () => true },
      addMcpEntryPath: "/abs/node_modules/add-mcp/bin.js",
      nodeBinaryPath: NODE_BINARY,
      cliEntryPath: CLI_ENTRY,
    });

    expect(outcome.status).toBe("registered");
    expect(outcome.piWriteStatus).toBe("registered");
    expect(capture.requests).toHaveLength(0);
    expect(outcome.manualCommand).toContain("pi mcp add trailstep");
    const parsed = JSON.parse(await readFile(join(projectDir, ".pi", "mcp.json"), "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.mcpServers.trailstep?.exposure).toBe("codemode");
  });

  it("surfaces an updated result when reconciling a stale TrailStep pi entry", async () => {
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    const oldGlobalEntry = "/old/.local/lib/node_modules/@trailstep/cli/dist/index.js";
    await writeFile(
      join(projectDir, ".pi", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          trailstep: {
            command: "/old/bin/node",
            args: [oldGlobalEntry, "mcp"],
            env: { TRAILSTEP_CLI_ENTRY: oldGlobalEntry },
            exposure: "direct",
            toolExposure: {},
            description: "legacy description",
          },
        },
      }),
      "utf8",
    );

    const capture = captureRunner();
    const { lines, io } = recordingIo();
    const outcome = await offerMcpRegistration({
      projectDir,
      io,
      runner: capture.runner,
      assumeYes: true,
      addMcpEntryPath: "/abs/node_modules/add-mcp/bin.js",
      nodeBinaryPath: NODE_BINARY,
      cliEntryPath: CLI_ENTRY,
    });

    expect(outcome.status).toBe("registered");
    expect(outcome.piWriteStatus).toBe("updated");
    expect(capture.requests).toHaveLength(0);
    expect(lines.some((line) => line.includes("Updated the TrailStep MCP server"))).toBe(true);
  });

  it("does not report registered when the pi write fails and prints the manual command", async () => {
    // A file named `.pi` blocks the `.pi` directory creation, so the pi
    // config write fails while pi is still detected as a target.
    await writeFile(join(projectDir, ".pi"), "not a directory", "utf8");

    const capture = captureRunner();
    const { lines, io } = recordingIo();
    const outcome = await offerMcpRegistration({
      projectDir,
      io,
      runner: capture.runner,
      scope: "project",
      prompts: { text: async () => "", select: async () => "", confirm: async () => true },
      addMcpEntryPath: "/abs/node_modules/add-mcp/bin.js",
      nodeBinaryPath: NODE_BINARY,
      cliEntryPath: CLI_ENTRY,
    });

    expect(outcome.status).toBe("failed");
    expect(outcome.piWriteStatus).toBe("failed");
    expect(lines.some((line) => line.includes("Warning:"))).toBe(true);
    expect(lines.some((line) => line.includes("pi mcp add trailstep"))).toBe(true);
    expect(capture.requests).toHaveLength(0);
  });
});
