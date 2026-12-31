import { readdir } from "node:fs/promises";
import { join, posix, relative, sep } from "node:path";

import type {
  SurfaceArtifactExpectation,
  SurfaceArtifactsSpec,
} from "../../shared/project-context/surface-contract/surface-contract.js";
import type { SurfaceArtifact, SurfaceFinding } from "./validation.types.js";

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  mp4: "video/mp4",
  webm: "video/webm",
  html: "text/html",
  htm: "text/html",
  json: "application/json",
  txt: "text/plain",
  md: "text/markdown",
};

const UNKNOWN_MEDIA_TYPE = "application/octet-stream";

export function inferMediaType(filePath: string): string {
  const extension = filePath.slice(filePath.lastIndexOf(".") + 1).toLowerCase();
  return MEDIA_TYPES[extension] ?? UNKNOWN_MEDIA_TYPE;
}

function globToRegExp(glob: string): RegExp {
  const normalized = glob.replaceAll("\\", "/");
  let regex = "";
  let index = 0;
  while (index < normalized.length) {
    const char = normalized[index] ?? "";
    if (char === "*") {
      if (normalized[index + 1] === "*") {
        if (normalized[index + 2] === "/") {
          regex += "(?:.*/)?";
          index += 3;
          continue;
        }
        regex += ".*";
        index += 2;
        continue;
      }
      regex += "[^/]*";
      index += 1;
      continue;
    }
    if (char === "?") {
      regex += "[^/]";
      index += 1;
      continue;
    }
    regex += char.replace(/[|\\{}()[\]^$+*?.-]/gu, "\\$&");
    index += 1;
  }
  return new RegExp(`^${regex}$`, "u");
}

async function listFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  async function walk(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        files.push(fullPath);
      }
    }
  }
  await walk(root);
  return files.sort();
}

function toPosixRelative(root: string, fullPath: string): string {
  const rel = relative(root, fullPath);
  return sep === "/" ? rel : rel.split(sep).join(posix.sep);
}

export interface ScanSurfaceArtifactsResult {
  readonly artifacts: readonly SurfaceArtifact[];
  readonly findings: readonly SurfaceFinding[];
}

export async function scanSurfaceArtifacts(options: {
  readonly surfaceId: string;
  readonly artifactsDir: string;
  readonly spec: SurfaceArtifactsSpec | undefined;
}): Promise<ScanSurfaceArtifactsResult> {
  const { surfaceId, artifactsDir } = options;
  const expectations: readonly SurfaceArtifactExpectation[] = options.spec?.expect ?? [];
  if (expectations.length === 0) {
    return { artifacts: [], findings: [] };
  }
  const files = await listFiles(artifactsDir);
  const artifacts: SurfaceArtifact[] = [];
  const findings: SurfaceFinding[] = [];
  const seenPaths = new Set<string>();
  for (const expectation of expectations) {
    const matcher = globToRegExp(expectation.glob);
    const matches = files.filter((file) => matcher.test(toPosixRelative(artifactsDir, file)));
    if (matches.length === 0) {
      if (expectation.required) {
        findings.push({
          severity: "blocking",
          summary: `Required artifact "${expectation.glob}" (${expectation.kind}) was not produced for surface "${surfaceId}".`,
          requiredFix: `Make surface "${surfaceId}" write a ${expectation.kind} matching "${expectation.glob}" under the artifacts directory.`,
        });
      }
      continue;
    }
    for (const file of matches) {
      if (seenPaths.has(file)) {
        continue;
      }
      seenPaths.add(file);
      const relativePath = toPosixRelative(artifactsDir, file);
      artifacts.push({
        name: `${surfaceId}:${relativePath}`,
        path: file,
        mediaType: expectation.mediaType ?? inferMediaType(file),
      });
    }
  }
  return { artifacts, findings };
}
