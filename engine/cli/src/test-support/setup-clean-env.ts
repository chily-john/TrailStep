import { tmpDir } from "./isolated.js";

for (const key of Object.keys(process.env)) {
  if (key.startsWith("TRAILSTEP_")) {
    delete process.env[key];
  }
}

// Unique OS temp home per worker process; cleaned up on process exit by the
// isolated helper registry.
const testHome = tmpDir("trailstep-vitest-home-");
process.env.HOME = testHome;
process.env.USERPROFILE = testHome;
