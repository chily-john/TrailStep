/**
 * Portable source-mode entry point for the architecture CLI.
 *
 * Root scripts run this file instead of a built dist entry, so a clean checkout
 * works after `pnpm install` with no separate build. The source entry is
 * resolved relative to this file, never the caller's working directory, and
 * `argv[1]` is set to the canonical source path so the CLI still sees itself as
 * the entrypoint when reached through a symlink.
 */

process.env.ARCH_SOURCE_MODE = "1";
await import("./typescript-loader.mjs");

import { fileURLToPath } from "node:url";

const entryUrl = new URL("./src/cli/cli.ts", import.meta.url);

process.argv[1] = fileURLToPath(entryUrl);
await import(entryUrl.href);
