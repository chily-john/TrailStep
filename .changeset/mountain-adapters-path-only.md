---
"@mountain/arch": minor
"@mountain/policy": minor
---

Formalize the language-adapter contract and add the path-only adapter kind. `@mountain/arch` exposes an open `AdapterRegistry` (`createAdapterRegistry`, `DEFAULT_ADAPTER_REGISTRY`, `ComponentParser`, source-reader hook) so consumers can register additional component parser kinds and pass them through `runArchCheck`/`buildGraph`; built-in TypeScript/JavaScript extraction and the `script-block` parser are unchanged. `@mountain/policy` validates path-only declarations (`role: "path-only"`, no query/parser), accepts a run-supplied component parser vocabulary, and allows a path-only tree without a tsconfig. Path-only files are inventoried as first-class source for path/shape/naming/width rules with no edges or unresolved-import diagnostics; unclassified non-TypeScript source files fail coverage closed in full and changed modes, with the existing exclude/`sourceOutOfScope` clearing paths. Adapter authoring is documented in `mountain/arch/README.md`.
