/**
 * Name of the per-project TrailStep state directory.
 *
 * The durable definition lives with the run store (`runtime/artifacts`), which
 * is an execution-layer module this band may not import. Config parsing and the
 * MCP loader still need the name without reaching back up, so they share this
 * lower-band copy until the constant moves to rank 0.
 */
export const TRAILSTEP_DIR_NAME = ".trailstep";
