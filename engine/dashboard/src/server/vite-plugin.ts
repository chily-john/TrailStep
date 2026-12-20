import { resolve } from "node:path";

import {
  resolveContainedRunArtifactPath,
  resolveProjectScope,
  validateRunIdentifier,
} from "@trailstep/core";
import type { Plugin } from "vite";

import { streamRunEvents } from "./events";
import { listRuns } from "./runs";

export function trailstepDashboardPlugin(options: { readonly cwd?: string } = {}): Plugin {
  const cwd = options.cwd ?? process.cwd();

  return {
    name: "trailstep-dashboard-local-api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        if (!request.url) {
          next();
          return;
        }

        const url = new URL(request.url, "http://localhost");

        if (request.method === "GET" && url.pathname === "/api/trailstep/runs") {
          const runs = await listRuns({ cwd });
          response.statusCode = 200;
          response.setHeader("Content-Type", "application/json; charset=utf-8");
          response.end(JSON.stringify({ runs }));
          return;
        }

        const match = url.pathname.match(/^\/api\/trailstep\/runs\/([^/]+)\/events\/stream$/);
        if (request.method === "GET" && match?.[1]) {
          const runId = decodeURIComponent(match[1]);
          const scope = await resolveProjectScope({ cwd, env: process.env });
          const runsRoot = resolve(scope.runsRoot);
          let runDir: string;
          try {
            // Same canonical containment rule as the core run-identifier
            // validator: realpath-confine the run inside the runs root so a
            // symlinked run directory cannot escape it.
            const validated = await validateRunIdentifier(runId, {
              cwd,
              runsRoot,
              access: "inspect",
              form: "name",
            });
            // Confine the events file itself too: a legitimate run directory
            // can contain a symlinked events.jsonl pointing outside it.
            await resolveContainedRunArtifactPath(validated.runDir, "events.jsonl");
            runDir = validated.runDir;
          } catch {
            response.statusCode = 400;
            response.end("Invalid run id");
            return;
          }

          response.statusCode = 200;
          response.setHeader("Content-Type", "text/event-stream");
          response.setHeader("Cache-Control", "no-cache, no-transform");
          response.setHeader("Connection", "keep-alive");
          response.write("retry: 1000\n\n");

          const close = streamRunEvents({ runDir, response });
          request.on("close", close);
          return;
        }

        next();
      });
    },
  };
}
