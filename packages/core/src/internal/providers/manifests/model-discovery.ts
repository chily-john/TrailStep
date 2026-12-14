/**
 * The closed provider model-discovery vocabulary.
 *
 * `TrailStepProviderModelDiscoveryManifest` (rank 0) keeps `outputParser` as
 * an open string so a manifest naming a parser this core does not know still
 * parses; this is the closed set the CLI can actually interpret, so a switch
 * over `outputParser` is exhaustive. The two shapes are deliberately not
 * merged: the serializable contract must not import the provider band.
 */
export type ProviderModelDiscoveryOutputParser = "pi-list-models-table";

/**
 * A provider CLI invocation that lists the provider's models, plus the parser
 * that reads its output.
 */
export interface ProviderModelDiscoverySpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly outputParser: ProviderModelDiscoveryOutputParser;
}
