/**
 * Syncs the generated CLI command blocks from the single command catalog.
 *
 * The packaged usage skill and the package README each carry a copy of
 * `commandUsageLines()`. This module owns the only writer for those two
 * generated blocks and refuses any path outside the two sanctioned files. A
 * missing heading or fence fails clearly instead of guessing or appending.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { commandUsageLines } from "./command-catalog.js";

export const CLI_SKILL_TARGET_PATH = "engine/cli/trailstep-skill/SKILL.md";
export const CLI_README_TARGET_PATH = "engine/cli/README.md";

const SKILL_SECTION_HEADING = "## CLI command catalog";
const README_SECTION_HEADING = "## Common commands";

export interface CliCommandDocsSyncResult {
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
}

export interface CliCommandDocsSyncOptions {
  readonly cliRoot: string;
  readonly usageLines?: readonly string[];
  readonly readText?: (path: string) => string;
  readonly writeText?: (path: string, content: string) => void;
}

function replaceFencedBashBlock(
  markdown: string,
  heading: string,
  targetPath: string,
  lines: readonly string[],
): string {
  const headingIndex = markdown.indexOf(heading);
  if (headingIndex === -1) {
    throw new Error(
      `pnpm arch:sync: ${targetPath} is missing the "${heading}" heading; refusing to write.`,
    );
  }
  const fenceStart = markdown.indexOf("```bash\n", headingIndex);
  if (fenceStart === -1) {
    throw new Error(
      `pnpm arch:sync: ${targetPath} is missing a bash fenced block after "${heading}"; refusing to write.`,
    );
  }
  const contentStart = fenceStart + "```bash\n".length;
  const fenceEnd = markdown.indexOf("\n```", contentStart);
  if (fenceEnd === -1) {
    throw new Error(
      `pnpm arch:sync: ${targetPath} has an unclosed bash fenced block after "${heading}"; refusing to write.`,
    );
  }
  return `${markdown.slice(0, contentStart)}${lines.join("\n")}${markdown.slice(fenceEnd)}`;
}

/** Renders the packaged skill with its catalog block replaced from `usageLines`. */
export function renderSkillCommandCatalog(
  skillMarkdown: string,
  usageLines: readonly string[] = commandUsageLines(),
): string {
  return replaceFencedBashBlock(
    skillMarkdown,
    SKILL_SECTION_HEADING,
    CLI_SKILL_TARGET_PATH,
    usageLines,
  );
}

/** Renders the README with its `## Common commands` block replaced from `usageLines`. */
export function renderReadmeCommonCommands(
  readmeMarkdown: string,
  usageLines: readonly string[] = commandUsageLines(),
): string {
  return replaceFencedBashBlock(
    readmeMarkdown,
    README_SECTION_HEADING,
    CLI_README_TARGET_PATH,
    usageLines,
  );
}

/**
 * Writes only the two sanctioned CLI documentation targets. Both files are
 * read and validated before either write so a missing marker never leaves a
 * half-synced pair.
 */
export function syncCliCommandDocs(options: CliCommandDocsSyncOptions): CliCommandDocsSyncResult {
  const cliRoot = resolve(options.cliRoot);
  const readText = options.readText ?? ((path: string) => readFileSync(path, "utf8"));
  const writeText =
    options.writeText ?? ((path: string, content: string) => writeFileSync(path, content, "utf8"));
  const usageLines = options.usageLines ?? commandUsageLines();
  const targets = [
    {
      relativePath: "trailstep-skill/SKILL.md",
      sanctionedPath: CLI_SKILL_TARGET_PATH,
      render: renderSkillCommandCatalog,
    },
    {
      relativePath: "README.md",
      sanctionedPath: CLI_README_TARGET_PATH,
      render: renderReadmeCommonCommands,
    },
  ] as const;

  const prepared = targets.map((target) => {
    const absolutePath = resolve(cliRoot, target.relativePath);
    const before = readText(absolutePath);
    const after = target.render(before, usageLines);
    return { ...target, absolutePath, before, after };
  });

  const changed: string[] = [];
  const unchanged: string[] = [];
  for (const target of prepared) {
    if (target.before === target.after) {
      unchanged.push(target.sanctionedPath);
      continue;
    }
    writeText(target.absolutePath, target.after);
    changed.push(target.sanctionedPath);
  }
  return { changed, unchanged };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && pathToFileURL(resolve(entry)).href === import.meta.url;
}

if (isMainModule()) {
  try {
    const cliRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
    const result = syncCliCommandDocs({ cliRoot });
    for (const path of result.changed) {
      console.log(`arch:sync: wrote ${path}`);
    }
    for (const path of result.unchanged) {
      console.log(`arch:sync: already up to date ${path}`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
