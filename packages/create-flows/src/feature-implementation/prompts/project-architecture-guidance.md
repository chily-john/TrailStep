# Architecture awareness

When this prompt contains a `## Project architecture` section, its rulings are normative for this step: they override generic conventions and any conflicting assumption you would otherwise invent.

If this prompt does not contain a `## Project architecture` section (or it is silent on the decision at hand), read `architecture/README.md` at the project root before naming files, choosing module boundaries, or ordering dependencies. It indexes the accepted charter, decision records and open questions.

Also check the project's own convention files when they exist — `CLAUDE.md`, `AGENTS.md`, ADRs, or an equivalent README section — and prefer their established module/package boundaries, naming conventions and file layout over introducing new ones. When injected architecture rulings conflict with those convention files, the injected rulings take precedence. When the project's own guidance is silent or ambiguous on a non-trivial integration choice, state the assumption explicitly instead of silently picking a convention.
