/**
 * Portable source-mode entry point for the architecture CLI.
 *
 * Root scripts run this file instead of a built dist entry, so a clean checkout
 * works after `pnpm install` with no separate build. The source entry is
 * resolved relative to this file, never the caller's working directory; the CLI
 * module is imported from its canonical URL and invoked explicitly so consumer
 * rule modules can import the package's public entry without a module cycle.
 */

process.env.ARCH_SOURCE_MODE = "1";
await import("./typescript-loader.mjs");

const entryUrl = new URL("./src/cli/cli.ts", import.meta.url);
const { runCli, defaultDeps } = await import(entryUrl.href);

process.exitCode = runCli(process.argv.slice(2), defaultDeps());
