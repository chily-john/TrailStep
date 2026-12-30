/**
 * Minimal string sampler for common JSON Schema `pattern` regular expressions.
 *
 * Rank-0 support for `schema-example`; not part of the public json surface.
 */
export function sampleForPattern(pattern: string): string | undefined {
  let position = 0;

  function parseExpression(): string {
    let sample = parseSequence();
    while (position < pattern.length && pattern[position] === "|") {
      position += 1;
      const alternative = parseSequence();
      if (sample.length === 0) {
        sample = alternative;
      }
    }
    return sample;
  }

  function parseSequence(): string {
    let result = "";
    while (position < pattern.length) {
      const char = pattern[position];
      if (char === "|" || char === ")") {
        break;
      }
      result += parseTerm();
    }
    return result;
  }

  function parseTerm(): string {
    let base = parseAtom();
    const quantifier = pattern[position];
    if (quantifier === "*" || quantifier === "?") {
      position += 1;
      return "";
    }
    if (quantifier === "+") {
      position += 1;
      return base;
    }
    if (quantifier === "{") {
      const end = pattern.indexOf("}", position);
      if (end !== -1) {
        const body = pattern.slice(position + 1, end);
        position = end + 1;
        const [minPart] = body.split(",");
        const count = Number.parseInt(minPart ?? "", 10);
        if (Number.isFinite(count) && count >= 0) {
          base = base.repeat(count);
        }
      }
    }
    return base;
  }

  function parseAtom(): string {
    if (position >= pattern.length) {
      return "";
    }
    const char = pattern[position];
    position += 1;

    if (char === "^" || char === "$") {
      return "";
    }
    if (char === ".") {
      return "a";
    }
    if (char === "(") {
      if (pattern.startsWith("?:", position)) {
        position += 2;
      } else if (pattern.startsWith("?=", position) || pattern.startsWith("?!", position)) {
        const end = pattern.indexOf(")", position);
        position = end === -1 ? pattern.length : end + 1;
        return "";
      }
      const inner = parseExpression();
      if (pattern[position] === ")") {
        position += 1;
      }
      return inner;
    }
    if (char === "[") {
      let characterClass = "[";
      while (position < pattern.length && pattern[position] !== "]") {
        const current = pattern[position] ?? "";
        if (current === "\\" && position + 1 < pattern.length) {
          characterClass += current + (pattern[position + 1] ?? "");
          position += 2;
        } else {
          characterClass += current;
          position += 1;
        }
      }
      if (pattern[position] === "]") {
        characterClass += "]";
        position += 1;
      }
      return pickFromCharacterClass(characterClass);
    }
    if (char === "\\") {
      const escaped = pattern[position] ?? "";
      position += 1;
      return escapedSample(escaped);
    }
    return char ?? "";
  }

  try {
    const sample = parseExpression();
    new RegExp(pattern);
    return sample;
  } catch {
    return undefined;
  }
}

function pickFromCharacterClass(characterClass: string): string {
  let regex: RegExp;
  try {
    regex = new RegExp(`^${characterClass}$`);
  } catch {
    return "a";
  }

  for (const candidate of ["a", "b", "A", "B", "0", "1", "x", "_", "-", " ", "/", "@", ".", ":"]) {
    if (regex.test(candidate)) {
      return candidate;
    }
  }
  return "a";
}

function escapedSample(escaped: string): string {
  switch (escaped) {
    case "d":
      return "0";
    case "D":
      return "a";
    case "w":
      return "a";
    case "W":
      return "-";
    case "s":
      return " ";
    case "S":
      return "a";
    case "b":
    case "B":
      return "";
    default:
      return escaped;
  }
}
