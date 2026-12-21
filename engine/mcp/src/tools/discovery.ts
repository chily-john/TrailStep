/** Discovery wrappers: `trst_list_workflows` and `trst_describe_workflow` over CLI workflows list/describe --json. */
import { runCliJson } from "./cli_spawn.js";

export async function trstListWorkflows(options: {
  readonly query?: string;
  readonly tag?: string;
  readonly limit?: number | string;
  readonly cursor?: string;
  readonly detail?: "brief" | "full";
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cliEntry?: string;
  readonly homeDir?: string;
}): Promise<Record<string, unknown>> {
  const args = ["workflows", "list"];
  if (options.query !== undefined) {
    args.push("--query", options.query);
  }
  if (options.tag !== undefined) {
    args.push("--tag", options.tag);
  }
  if (options.limit !== undefined) {
    args.push("--limit", String(options.limit));
  }
  if (options.cursor !== undefined) {
    args.push("--cursor", options.cursor);
  }
  if (options.detail !== undefined) {
    args.push("--detail", options.detail);
  }
  args.push("--json");
  return await runCliJson({
    args,
    cwd: options.cwd ?? process.cwd(),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.cliEntry === undefined ? {} : { cliEntry: options.cliEntry }),
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  });
}

export async function trstDescribeWorkflow(options: {
  readonly ref: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cliEntry?: string;
  readonly homeDir?: string;
}): Promise<Record<string, unknown>> {
  return await runCliJson({
    args: ["workflows", "describe", options.ref, "--json"],
    cwd: options.cwd ?? process.cwd(),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.cliEntry === undefined ? {} : { cliEntry: options.cliEntry }),
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  });
}
