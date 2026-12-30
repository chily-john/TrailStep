/** Quotes a value for display in a shell command when it contains whitespace or quotes. */
export function quoteForShell(value: string): string {
  return /[\s"]/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value;
}

/**
 * Quotes one value as a POSIX single-quoted shell argument. Embedded single
 * quotes are escaped as `'\''`, so the result is safe for shell command lines
 * containing whitespace, quotes or shell metacharacters.
 */
export function quoteShellArgument(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
