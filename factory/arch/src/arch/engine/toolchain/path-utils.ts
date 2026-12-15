import path from "node:path";

/**
 * Path helpers shared by the engine.
 *
 * Every comparison uses `node:path`, never a string `split("/")` on a raw
 * filesystem path: on Windows a path uses `\` and splitting on `/` would make a
 * nested folder look like a single segment. The manifest's declared roots are
 * `/`-separated by contract, and `path.resolve` normalizes them to the host
 * separator.
 */

/** Converts a native path to the `/`-separated form used in graph output. */
function toPosixPath(value: string): string {
  return path.sep === "/" ? value : value.split(path.sep).join("/");
}

/**
 * True when `child` is strictly inside `parent`. Uses `path.relative`, so a
 * sibling whose name merely starts with the parent's name is not inside it,
 * and a different Windows drive is never inside.
 */
export function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);

  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/** The project-root-relative, `/`-separated path used in every graph record. */
export function relativePosixPath(parent: string, child: string): string {
  return toPosixPath(path.relative(parent, child));
}

/** Locale-independent string order, so golden JSON is byte-stable across machines. */
export function compareStrings(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

/**
 * Escapes one glob into a regular expression. `**` spans path segments, `*`
 * and `?` stay inside one segment. Patterns are repo-relative and anchored, so
 * `scripts/**` never matches `packages/scripts/...` and `*.config.ts` never
 * matches a nested config.
 */
function globToRegExp(glob: string): RegExp {
  let pattern = "";
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index];
    if (character === "*") {
      if (glob[index + 1] === "*") {
        index += 1;
        if (glob[index + 1] === "/") {
          index += 1;
          pattern += "(?:.*/)?";
        } else {
          pattern += ".*";
        }
      } else {
        pattern += "[^/]*";
      }
    } else if (character === "?") {
      pattern += "[^/]";
    } else if (character !== undefined) {
      pattern += character.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${pattern}$`);
}

/** True when the repo-relative path matches any of the globs. */
export function matchesAnyGlob(globs: readonly string[], filePath: string): boolean {
  return globs.some((glob) => globToRegExp(glob).test(filePath));
}
