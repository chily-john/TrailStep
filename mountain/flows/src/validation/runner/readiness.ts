import { access } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

import type { ManagedCommandResult, startManagedProcess } from "@trailstep/authoring";
import type { SurfaceReadiness } from "../../shared/project-context/surface-contract/surface-contract.js";
import {
  isPathWithin,
  resolveAgainstCwd,
  resolveContainedPathReal,
  substitutePlaceholders,
} from "./command-executor.js";
import { VALIDATION_LIMITS } from "./limits.js";

const sleep = (ms: number): Promise<void> =>
  new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

export async function allocateLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolvePort, rejectPort) => {
    const server = net.createServer();
    server.once("error", rejectPort);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        rejectPort(new Error("Could not allocate a loopback port."));
        return;
      }
      const { port } = address;
      server.close(() => resolvePort(port));
    });
  });
}

function probeHttp(url: string, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolveProbe) => {
    let settled = false;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      resolveProbe(false);
      return;
    }
    const client = parsed.protocol === "https:" ? https : http;
    const finish = (value: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      request.destroy();
      resolveProbe(value);
    };
    const request = client.get(parsed, { timeout: timeoutMs }, (response) => {
      response.resume();
      const status = response.statusCode ?? 0;
      finish(status >= 200 && status < 400);
    });
    request.on("timeout", () => finish(false));
    request.on("error", () => finish(false));
  });
}

function probeTcp(url: string, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolveProbe) => {
    let host = url;
    let portText = "";
    if (url.includes("://")) {
      try {
        const parsed = new URL(url);
        host = parsed.hostname;
        portText = parsed.port;
      } catch {
        resolveProbe(false);
        return;
      }
    } else {
      const separator = url.lastIndexOf(":");
      if (separator <= 0) {
        resolveProbe(false);
        return;
      }
      host = url.slice(0, separator);
      portText = url.slice(separator + 1);
    }
    const port = Number(portText);
    if (!Number.isInteger(port) || port <= 0) {
      resolveProbe(false);
      return;
    }
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      resolveProbe(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function probeFile(pathValue: string): Promise<boolean> {
  try {
    await access(pathValue);
    return true;
  } catch {
    return false;
  }
}

export function patternMatches(pattern: string, value: string): boolean {
  try {
    return new RegExp(pattern, "u").test(value);
  } catch {
    return false;
  }
}

function waitForExitWithTimeout(
  handle: ReturnType<typeof startManagedProcess>,
  timeoutMs: number,
): Promise<ManagedCommandResult | undefined> {
  return new Promise((resolveWait) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      resolveWait(undefined);
    }, timeoutMs);
    timer.unref?.();
    handle.waitForExit().then(
      (result) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolveWait(result);
      },
      () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolveWait(undefined);
      },
    );
  });
}

export interface ReadinessOutcome {
  readonly ready: boolean;
  readonly reason: string;
}

export async function waitForReadiness(options: {
  readonly handle: ReturnType<typeof startManagedProcess>;
  readonly readiness: SurfaceReadiness;
  readonly cwd: string;
  readonly vars: { readonly port: string; readonly artifacts: string };
  readonly timeoutMs: number;
  /** Runtime containment roots for file readiness (project + scratch). */
  readonly allowedRoots?: readonly string[];
}): Promise<ReadinessOutcome> {
  const { handle, readiness, cwd, vars } = options;
  const deadline = Date.now() + options.timeoutMs;
  const kind = readiness.kind;
  if (kind === "exit") {
    const result = await waitForExitWithTimeout(handle, options.timeoutMs);
    if (result === undefined) {
      return { ready: false, reason: `readiness exit timed out after ${options.timeoutMs}ms` };
    }
    if (result.timedOut || result.aborted) {
      return { ready: false, reason: "launch was terminated before readiness exit" };
    }
    return result.exitCode === 0
      ? { ready: true, reason: "launch exited 0" }
      : { ready: false, reason: `launch exited ${String(result.exitCode)} before readiness` };
  }
  const url = readiness.url === undefined ? undefined : substitutePlaceholders(readiness.url, vars);
  const pattern =
    readiness.pattern === undefined ? undefined : substitutePlaceholders(readiness.pattern, vars);
  let filePath: string | undefined;
  if (kind === "file" && url !== undefined) {
    const resolved = resolveAgainstCwd(cwd, url);
    if (options.allowedRoots !== undefined) {
      const contained = await resolveContainedPathReal(cwd, url, options.allowedRoots);
      const lexicallyInside = options.allowedRoots.some((root) => isPathWithin(root, resolved));
      if (contained === undefined || !lexicallyInside) {
        return {
          ready: false,
          reason:
            "file readiness path resolves outside the project and scratch artifacts directories",
        };
      }
    }
    filePath = resolved;
  }
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return { ready: false, reason: `readiness ${kind} timed out after ${options.timeoutMs}ms` };
    }
    const probeTimeout = Math.min(VALIDATION_LIMITS.probeTimeoutMs, remaining);
    let ready = false;
    if (kind === "http" && url !== undefined) {
      ready = await probeHttp(url, probeTimeout);
    } else if (kind === "tcp" && url !== undefined) {
      ready = await probeTcp(url, probeTimeout);
    } else if (kind === "stdout" && pattern !== undefined) {
      // Readiness stdout patterns match the launch's stdout stream only;
      // stderr must never satisfy a stdout probe.
      ready = patternMatches(pattern, handle.readOutput().stdout);
    } else if (kind === "file" && filePath !== undefined) {
      ready = await probeFile(filePath);
    }
    if (ready) {
      return { ready: true, reason: `readiness ${kind} satisfied` };
    }
    if (handle.exited) {
      return { ready: false, reason: `launch exited before readiness ${kind} was satisfied` };
    }
    const wait = Math.max(1, Math.min(VALIDATION_LIMITS.pollIntervalMs, deadline - Date.now()));
    await sleep(wait);
  }
}
