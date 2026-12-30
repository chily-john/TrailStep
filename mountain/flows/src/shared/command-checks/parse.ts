import type { ParsedCommand } from "./command-checks.types.js";

const SHELL_META_CHARS = new Set(["|", "&", ";", "<", ">", "(", ")"]);

/**
 * Splits a plain command string into argv without invoking a shell. Quotes
 * group an argument; shell metacharacters, backticks and command substitution
 * are rejected instead of interpreted.
 */
export function parseCommand(command: string): ParsedCommand {
  const argv: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";
    if (!quote && SHELL_META_CHARS.has(char)) {
      return { ok: false, reason: `shell metacharacter '${char}' is not allowlisted` };
    }
    if (!quote && char === "$" && command[index + 1] === "(") {
      return { ok: false, reason: "command substitution is not allowlisted" };
    }
    if (char === "`") {
      return { ok: false, reason: "backtick command substitution is not allowlisted" };
    }
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (/\s/u.test(char)) {
      if (current.length > 0) {
        argv.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }

  if (quote) {
    return { ok: false, reason: "unterminated quoted argument" };
  }
  if (current.length > 0) {
    argv.push(current);
  }
  if (argv.length === 0) {
    return { ok: false, reason: "empty command" };
  }
  return { ok: true, argv };
}
