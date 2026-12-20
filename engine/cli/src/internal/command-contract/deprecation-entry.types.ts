/**
 * Shape of one deprecation-manifest entry as the CLI consumes it.
 *
 * This lives in the command contract (rank 0) because `CliCommandContext`
 * carries an optional manifest override; the scanner in
 * `notices/deprecations/` imports it from here.
 */
export interface TrailStepDeprecationEntry {
  readonly packageName: string;
  readonly symbol: string;
  readonly deprecatedSince: string;
  readonly removedIn?: string;
  readonly message: string;
  readonly replacement?: string;
}
