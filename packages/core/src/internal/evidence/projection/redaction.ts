import { isPlainObject } from "../../../json/json.js";

export type ArtifactAccess = "json" | "text" | "denied";

export function artifactAccess(artifactPath: string): ArtifactAccess {
  if (
    artifactPath === "state.json" ||
    artifactPath === "global-state.json" ||
    artifactPath === "track.json"
  ) {
    return "json";
  }
  if (/^branches\/[A-Za-z0-9._-]+\.state\.json$/u.test(artifactPath)) {
    return "json";
  }
  if (/^steps\/[A-Za-z0-9._-]+\/(?:usage|attempts)\.json$/u.test(artifactPath)) {
    return "json";
  }
  if (/^steps\/[A-Za-z0-9._-]+\/session-description\.md$/u.test(artifactPath)) {
    return "text";
  }
  return "denied";
}

export function sanitizeArtifactContent(
  artifactPath: string,
  access: Exclude<ArtifactAccess, "denied">,
  content: string,
  options: { readonly maxBytes: number; readonly sourceTruncated: boolean },
): { readonly text: string; readonly truncated: boolean; readonly redacted: boolean } {
  if (access === "json") {
    // Structural deny-key redaction runs on the raw text before parsing or
    // truncation. If the bounded read cut the JSON mid-document, JSON.parse
    // fails; the fallback then reuses this already-redacted text instead of
    // downgrading to regex-only redaction.
    const structurallyRedacted = redactDeniedJsonKeys(content);
    try {
      const parsed: unknown = JSON.parse(structurallyRedacted);
      if (artifactPath === "track.json" && isPlainObject(parsed)) {
        const picked = pickTrackSummary(parsed);
        const json = JSON.stringify(picked, null, 2);
        const text = truncateUtf8(json, options.maxBytes);
        return {
          text,
          truncated: options.sourceTruncated || text !== json,
          redacted: true,
        };
      }
      const sanitized = sanitizeJsonValue(parsed, 0);
      const json = JSON.stringify(sanitized.value, null, 2);
      const text = truncateUtf8(redactSecrets(json), options.maxBytes);
      return {
        text,
        truncated: options.sourceTruncated || text !== json,
        redacted: true,
      };
    } catch {
      // A truncated JSON preview is not parseable; fall through to a redacted
      // text excerpt so the caller still gets a bounded observation.
    }
    const redacted = redactSecrets(structurallyRedacted);
    const text = truncateUtf8(redacted, options.maxBytes);
    return {
      text,
      truncated: options.sourceTruncated || text !== redacted,
      redacted: structurallyRedacted !== content || redacted !== structurallyRedacted,
    };
  }

  const redacted = redactSecrets(content);
  const text = truncateUtf8(redacted, options.maxBytes);
  return {
    text,
    truncated: options.sourceTruncated || text !== redacted,
    redacted: redacted !== content,
  };
}

function pickTrackSummary(track: Record<string, unknown>): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of [
    "runId",
    "status",
    "workers",
    "ownerPid",
    "failurePolicy",
    "rootBranchId",
    "terminalBranchId",
    "terminalKind",
    "splitOccurred",
  ]) {
    const value = track[key];
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      picked[key] = value;
    }
  }
  if (Array.isArray(track.branches)) {
    picked.branches = track.branches.slice(0, 32).map((branch) => {
      if (isPlainObject(branch) === false) {
        return {};
      }
      const summary: Record<string, unknown> = {};
      for (const key of [
        "branchId",
        "requestedBranchId",
        "parentBranchId",
        "status",
        "workflowId",
        "latestStepIndex",
        "latestStepId",
      ]) {
        const value = branch[key];
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
          summary[key] = value;
        }
      }
      return summary;
    });
  }
  return picked;
}

const DENIED_JSON_KEYS: ReadonlySet<string> = new Set([
  "answer",
  "answers",
  "api-key",
  "api_key",
  "apikey",
  "accesstoken",
  "authorization",
  "content",
  "contents",
  "credential",
  "credentials",
  "env",
  "environment",
  "failure",
  "failures",
  "input",
  "inputs",
  "interactive",
  "message",
  "messages",
  "output",
  "outputs",
  "password",
  "prompt",
  "prompts",
  "question",
  "reason",
  "refresh_token",
  "request",
  "requests",
  "secret",
  "secrets",
  "session",
  "sessions",
  "stderr",
  "stdout",
  "terminal_output",
  "terminaloutput",
  "token",
  "tokens",
  "transcript",
  "transcripts",
  "work",
]);

/**
 * Redact denied object keys from raw JSON text without requiring the document
 * to be complete or parseable. Keys are recognized as JSON string tokens
 * followed (after whitespace) by `:`, so text inside a string value is never
 * mistaken for a key. A denied key's value is skipped as one balanced JSON
 * value; when truncation cuts the value short, everything to the end of the
 * available text is removed. This runs before any size or parse fallback, so
 * a truncated artifact cannot leak a denied value.
 */
function redactDeniedJsonKeys(text: string): string {
  let output = "";
  let index = 0;
  while (index < text.length) {
    const char = text.charAt(index);
    if (char !== '"') {
      output += char;
      index += 1;
      continue;
    }
    const tokenEnd = readJsonStringToken(text, index);
    const token = text.slice(index, tokenEnd);
    let afterToken = tokenEnd;
    while (afterToken < text.length && isJsonWhitespace(text.charAt(afterToken))) {
      afterToken += 1;
    }
    const key = decodeJsonStringToken(token);
    if (
      text.charAt(afterToken) !== ":" ||
      key === undefined ||
      DENIED_JSON_KEYS.has(key.toLowerCase()) === false
    ) {
      output += token;
      index = tokenEnd;
      continue;
    }
    output += text.slice(index, afterToken + 1);
    const valueEnd = findJsonValueEnd(text, afterToken + 1);
    output += ' "[REDACTED]"';
    index = valueEnd;
  }
  return output;
}

/** Return the index just past a JSON string token beginning at `start`. */
function readJsonStringToken(text: string, start: number): number {
  let index = start + 1;
  while (index < text.length) {
    const char = text.charAt(index);
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === '"') {
      return index + 1;
    }
    index += 1;
  }
  return text.length;
}

function decodeJsonStringToken(token: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(token);
    return typeof parsed === "string" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Find the end of one JSON value, tolerating a truncated final value. */
function findJsonValueEnd(text: string, start: number): number {
  let index = start;
  while (index < text.length && isJsonWhitespace(text.charAt(index))) {
    index += 1;
  }
  const first = text.charAt(index);
  if (first === '"') {
    return readJsonStringToken(text, index);
  }
  if (first === "{" || first === "[") {
    let depth = 0;
    while (index < text.length) {
      const char = text.charAt(index);
      if (char === '"') {
        index = readJsonStringToken(text, index);
        continue;
      }
      if (char === "{" || char === "[") {
        depth += 1;
      } else if (char === "}" || char === "]") {
        depth -= 1;
        if (depth === 0) {
          return index + 1;
        }
      }
      index += 1;
    }
    return text.length;
  }
  while (index < text.length) {
    const char = text.charAt(index);
    if (char === "," || char === "}" || char === "]" || isJsonWhitespace(char)) {
      break;
    }
    index += 1;
  }
  return index;
}

function isJsonWhitespace(char: string): boolean {
  return char === " " || char === "\t" || char === "\n" || char === "\r";
}

function sanitizeJsonValue(value: unknown, depth: number): { readonly value: unknown } {
  if (depth > 6) {
    return { value: "[depth-limited]" };
  }
  if (typeof value === "string") {
    return { value: truncateText(redactSecrets(value), 512) };
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return { value };
  }
  if (Array.isArray(value)) {
    return {
      value: value.slice(0, 50).map((entry) => sanitizeJsonValue(entry, depth + 1).value),
    };
  }
  if (isPlainObject(value)) {
    const sanitized: Record<string, unknown> = {};
    let count = 0;
    for (const [key, entry] of Object.entries(value)) {
      if (count >= 50) {
        break;
      }
      if (DENIED_JSON_KEYS.has(key.toLowerCase())) {
        continue;
      }
      sanitized[key] = sanitizeJsonValue(entry, depth + 1).value;
      count += 1;
    }
    return { value: sanitized };
  }
  return { value: String(value) };
}

export function redactSecrets(text: string): string {
  return text
    .replace(/sk-[A-Za-z0-9_-]{8,}/gu, "[REDACTED]")
    .replace(/gh[pousr]_[A-Za-z0-9]{8,}/gu, "[REDACTED]")
    .replace(/xox[baprs]-[A-Za-z0-9-]{8,}/gu, "[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/giu, "$1[REDACTED]")
    .replace(
      /((?:api[_-]?key|token|secret|password|passwd|authorization)\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/giu,
      "$1[REDACTED]",
    );
}

export function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
}

export function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  const marker = "\n…[truncated]";
  const markerBytes = Buffer.byteLength(marker, "utf8");
  if (maxBytes <= markerBytes) {
    return marker.slice(0, Math.max(0, maxBytes));
  }
  let output = "";
  let bytes = 0;
  for (const char of text) {
    const charBytes = Buffer.byteLength(char, "utf8");
    if (bytes + charBytes > maxBytes - markerBytes) {
      break;
    }
    output += char;
    bytes += charBytes;
  }
  return `${output}${marker}`;
}
