import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { authoring, errorMessage } from "@trailstep/core";

const MAX_RESULT_BYTES = 1024 * 1024;
const MAX_CAPTURE_CHARS = 64_000;
const WORKER_SOURCE = `
import { readFile, writeFile } from "node:fs/promises";
const [requestPath, resultPath, moduleUrl, exportName] = process.argv.slice(1);
const request = JSON.parse(await readFile(requestPath, "utf8"));
const loaded = await import(moduleUrl);
const cleaner = loaded[exportName];
if (typeof cleaner !== "function") {
  process.stderr.write("Storage cleaner export " + exportName + " is not a function.");
  process.exit(4);
}
const report = await cleaner(request);
await writeFile(resultPath, JSON.stringify(report), "utf8");
`;

export type CleanerProcessOutcomeKind =
  | "ok"
  | "timed-out"
  | "aborted"
  | "runtime-error"
  | "invalid-report";

export interface CleanerProcessResult {
  readonly outcome: CleanerProcessOutcomeKind;
  /** Parsed JSON result when outcome is "ok". */
  readonly result?: unknown;
  /** Isolated failure message for non-ok outcomes. */
  readonly message?: string;
}

export interface RunCleanerProcessOptions {
  readonly modulePath: string;
  readonly exportName: string;
  readonly request: authoring.StorageCleanerRequest;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

/**
 * Run one resolved cleaner in an isolated child process.
 *
 * Request and result files live in a fresh `os.tmpdir()` directory (never the
 * project `.trailstep` tree or `TRAILSTEP_TMP_DIR`) removed in `finally`. The
 * child imports the module URL and calls the named export with the full
 * request envelope. Timeout, abort, crash, non-zero exit, missing result,
 * oversized result and invalid JSON settle as isolated outcomes.
 */
export async function runCleanerProcess(
  options: RunCleanerProcessOptions,
): Promise<CleanerProcessResult> {
  let tempDir: string | undefined;
  try {
    const tsxLoader = isTypeScriptModule(options.modulePath) ? resolveTsxLoaderPath() : undefined;
    tempDir = await mkdtemp(join(tmpdir(), "trailstep-storage-cleaner-"));
    const requestPath = join(tempDir, "request.json");
    const resultPath = join(tempDir, "result.json");
    await writeFile(requestPath, JSON.stringify(options.request), {
      encoding: "utf8",
      mode: 0o600,
    });
    await chmod(requestPath, 0o600);

    const argv = [
      process.execPath,
      ...(tsxLoader === undefined ? [] : ["--import", tsxLoader]),
      "--input-type=module",
      "--eval",
      WORKER_SOURCE,
      requestPath,
      resultPath,
      pathToFileURL(options.modulePath).href,
      options.exportName,
    ];
    const command = await authoring.runManagedCommand({
      argv,
      cwd: options.request.projectRoot,
      timeoutMs: options.timeoutMs,
      maxBuffer: MAX_CAPTURE_CHARS,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });

    if (command.aborted) {
      return { outcome: "aborted", message: "Storage cleaner was aborted." };
    }
    if (command.timedOut) {
      return {
        outcome: "timed-out",
        message: `Storage cleaner timed out after ${options.timeoutMs}ms.`,
      };
    }
    if (command.exitCode !== 0 || command.signal !== null) {
      const stderr = command.stderr.trim();
      const detail = stderr.length > 0 ? `: ${stderr}` : "";
      return {
        outcome: "runtime-error",
        message: `Storage cleaner exited with ${formatExit(command.exitCode, command.signal)}${detail}`,
      };
    }

    let resultStat: Awaited<ReturnType<typeof stat>>;
    try {
      resultStat = await stat(resultPath);
    } catch {
      return {
        outcome: "invalid-report",
        message: "Storage cleaner did not write a result file.",
      };
    }
    if (!resultStat.isFile()) {
      return {
        outcome: "invalid-report",
        message: "Storage cleaner result path is not a file.",
      };
    }
    if (resultStat.size > MAX_RESULT_BYTES) {
      return {
        outcome: "invalid-report",
        message: `Storage cleaner result exceeds ${MAX_RESULT_BYTES} bytes.`,
      };
    }
    const rawResult = await readFile(resultPath);
    if (rawResult.byteLength > MAX_RESULT_BYTES) {
      return {
        outcome: "invalid-report",
        message: `Storage cleaner result exceeds ${MAX_RESULT_BYTES} bytes.`,
      };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawResult.toString("utf8")) as unknown;
    } catch {
      return {
        outcome: "invalid-report",
        message: "Storage cleaner result is not valid JSON.",
      };
    }
    return { outcome: "ok", result: parsed };
  } catch (error) {
    return {
      outcome: "runtime-error",
      message: `Storage cleaner process failed: ${errorMessage(error)}`,
    };
  } finally {
    if (tempDir !== undefined) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

function isTypeScriptModule(path: string): boolean {
  return /\.(?:ts|mts)$/iu.test(path);
}

function resolveTsxLoaderPath(): string {
  const require = createRequire(import.meta.url);
  return require.resolve("tsx");
}

function formatExit(exitCode: number | null, signal: string | null): string {
  if (signal !== null) {
    return `signal ${signal}`;
  }
  return `exit code ${exitCode ?? "unknown"}`;
}
