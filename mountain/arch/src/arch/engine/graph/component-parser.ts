/**
 * The `script-block` component parser (PF9 S2).
 *
 * A tree declares a component adapter (`{ extension: ".svelte", role:
 * "component", parser: "script-block" }`) when its files carry code in a
 * non-TypeScript container. This parser is the one implementation of that
 * declared kind: it extracts the file's `<script>` block bodies and hands each
 * body to the same TypeScript parser and same `collectSpecifiers` visitor the
 * source graph uses, so a component's imports are measured exactly like a
 * module's and reported at the `.svelte` file's own line/column.
 *
 * Fail-closed contract: an unclosed block, a `<script src="…">` block, or
 * TypeScript parse diagnostics each become a `ParseError` the build turns into
 * one `ARCH-PARSE` finding. A malformed component is never a silent leaf.
 *
 * Deliberate limitation, mirroring the extraction strategy: the block ends at
 * the first literal `</script>`, so a `</script>` inside a string in the script
 * body truncates the block. That is the same shortcut an HTML tokenizer-free
 * extractor always makes; a component that needs the literal sequence must
 * escape it (`"<\\/script>"`), exactly as the Svelte compiler's own
 * `</script>`-terminated block expects.
 */

import ts from "typescript";
import { type CollectedSpecifier, collectParsedSpecifiers } from "./collect-specifiers.js";
import type {
  AdapterRegistry,
  AdapterRegistryOptions,
  AdapterSourceReader,
  ComponentParser,
  ParseError,
} from "./graph-types.js";

/** One extracted `<script>` body and where it starts in the component file. */
interface ScriptBlock {
  readonly body: string;
  /** Offset of the first body character, used for the position base. */
  readonly bodyStart: number;
}

/** One extraction failure, with the component-file offset that names it. */
interface ExtractionError {
  readonly offset: number;
  readonly message: string;
}

/** The parser's answer: the component's imports and every parse failure. */
export interface ParsedComponent {
  /** Non-empty only when the component has a well-formed script block. */
  readonly specifiers: readonly CollectedSpecifier[];
  /** One entry per malformed block or per TypeScript parse diagnostic. */
  readonly parseErrors: readonly ParseError[];
}

const SCRIPT_CLOSE = "</script>";

/**
 * TypeScript records syntactic errors on the `SourceFile` as `parseDiagnostics`,
 * a runtime field the public `typescript.d.ts` does not declare. The cast is the
 * narrow seam for it: without these diagnostics a malformed script would look
 * like a component with no imports, which is exactly the silent leaf this
 * parser must not produce.
 */
function syntacticDiagnostics(sourceFile: ts.SourceFile): readonly ts.Diagnostic[] {
  const internal = sourceFile as ts.SourceFile & {
    readonly parseDiagnostics?: readonly ts.Diagnostic[];
  };
  return internal.parseDiagnostics ?? [];
}

/** 1-based line/column of an offset in the component file. */
function positionAt(sourceText: string, offset: number): { line: number; column: number } {
  const before = sourceText.slice(0, offset);
  const lastNewline = before.lastIndexOf("\n");
  return { line: before.split("\n").length, column: offset - lastNewline };
}

function parseErrorAt(
  filePath: string,
  sourceText: string,
  offset: number,
  message: string,
): ParseError {
  const position = positionAt(sourceText, offset);
  return { file: filePath, line: position.line, column: position.column, message };
}

/**
 * Extracts every `<script …>…</script>` body in source order. A block with a
 * `src` attribute is rejected (the script is not in this file, so its imports
 * cannot be measured here); an unclosed open tag is rejected and ends
 * extraction, because the rest of the file is inside that block. The attribute
 * match is anchored to an attribute-name position, so a `data-src`, `srcset`
 * or `x-src` attribute is not a `src` attribute.
 */
function scriptBlocks(sourceText: string): {
  readonly blocks: readonly ScriptBlock[];
  readonly errors: readonly ExtractionError[];
} {
  const blocks: ScriptBlock[] = [];
  const errors: ExtractionError[] = [];
  // Local to this call: a shared `/g` regex would carry `lastIndex` between
  // components.
  const openTag = /<script\b([^>]*)>/gi;

  for (;;) {
    const open = openTag.exec(sourceText);
    if (open === null) {
      break;
    }
    const attributes = open[1] ?? "";
    const bodyStart = open.index + open[0].length;
    const close = sourceText.toLowerCase().indexOf(SCRIPT_CLOSE, bodyStart);
    if (close === -1) {
      errors.push({
        offset: open.index,
        message: "unclosed <script> block; the component's script cannot be parsed",
      });
      break;
    }
    if (/(?:^|\s)src\s*=/i.test(attributes)) {
      errors.push({
        offset: open.index,
        message:
          'a <script src="…"> block is unsupported; inline the script so its imports can be measured',
      });
    } else {
      blocks.push({ body: sourceText.slice(bodyStart, close), bodyStart });
    }
    openTag.lastIndex = close + SCRIPT_CLOSE.length;
  }

  return { blocks, errors };
}

/**
 * Parses a component's script blocks. Blocks are parsed independently and their
 * specifiers concatenated in source order; each block's positions are shifted
 * by the block's own start so the result carries the `.svelte` file's
 * coordinates. `lang="js"` needs no special case: the TypeScript parser accepts
 * JavaScript, and the file's script kind never changes the specifier visitor.
 */
function parseComponentScripts(filePath: string, sourceText: string): ParsedComponent {
  const { blocks, errors } = scriptBlocks(sourceText);
  const specifiers: CollectedSpecifier[] = [];
  const parseErrors: ParseError[] = errors.map((error) =>
    parseErrorAt(filePath, sourceText, error.offset, error.message),
  );

  for (const block of blocks) {
    const sourceFile = ts.createSourceFile(
      filePath,
      block.body,
      ts.ScriptTarget.Latest,
      false,
      ts.ScriptKind.TS,
    );
    specifiers.push(
      ...collectParsedSpecifiers(sourceFile, positionAt(sourceText, block.bodyStart)),
    );
    for (const diagnostic of syntacticDiagnostics(sourceFile)) {
      const offset =
        diagnostic.start === undefined ? block.bodyStart : block.bodyStart + diagnostic.start;
      parseErrors.push(
        parseErrorAt(
          filePath,
          sourceText,
          offset,
          ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
        ),
      );
    }
  }

  return { specifiers, parseErrors };
}

/** The built-in parser kind: extracts `<script>` blocks with the TypeScript parser. */
const BUILTIN_SCRIPT_BLOCK_PARSER: ComponentParser = { parse: parseComponentScripts };

/** The default source reader: the TypeScript host's UTF-8 file read. */
const DEFAULT_READ_SOURCE: AdapterSourceReader = (filePath) => ts.sys.readFile(filePath);

/**
 * Builds an open adapter registry. The `script-block` parser is always present;
 * `options.componentParsers` adds or overrides parser kinds by manifest
 * `parser` id, and `options.readSource` replaces the default file reader.
 * Invalid registrations fail closed at construction so a malformed parser can
 * never look like an empty component.
 */
export function createAdapterRegistry(options: AdapterRegistryOptions = {}): AdapterRegistry {
  const parsers = new Map<string, ComponentParser>([["script-block", BUILTIN_SCRIPT_BLOCK_PARSER]]);
  if (
    options.componentParsers !== undefined &&
    (options.componentParsers === null ||
      typeof options.componentParsers !== "object" ||
      Array.isArray(options.componentParsers))
  ) {
    throw new Error("adapter registry: componentParsers must be an object map");
  }
  if (options.readSource !== undefined && typeof options.readSource !== "function") {
    throw new Error("adapter registry: readSource must be a function when declared");
  }
  for (const [id, parser] of Object.entries(options.componentParsers ?? {})) {
    if (id.trim() === "") {
      throw new Error("adapter registry: component parser ids must be non-empty");
    }
    if (parser === null || typeof parser !== "object" || typeof parser.parse !== "function") {
      throw new Error(
        `adapter registry: component parser "${id}" must declare a parse(filePath, sourceText) function`,
      );
    }
    parsers.set(id, parser);
  }
  const readSource = options.readSource ?? DEFAULT_READ_SOURCE;
  return {
    parserIds: () => [...parsers.keys()].sort(),
    getComponentParser: (id) => parsers.get(id),
    readSource: (filePath) => readSource(filePath),
  };
}

/** The built-in adapter registry: TypeScript/JavaScript extraction and `script-block`. */
export const DEFAULT_ADAPTER_REGISTRY: AdapterRegistry = createAdapterRegistry();
