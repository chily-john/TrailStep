/**
 * Generic typed consumer supplements for the V-10 classification walk.
 * A consumer policy pack can supply its own lists; the generic
 * checker defaults to none.
 */
export interface SurfaceSupplement {
  readonly file: string;
  readonly reason: string;
}
export interface SurfaceConsumers {
  readonly testConsumedFiles: readonly SurfaceSupplement[];
  readonly devToolingConfigs: readonly SurfaceSupplement[];
}
export const DEFAULT_SURFACE_CONSUMERS: SurfaceConsumers = {
  testConsumedFiles: [],
  devToolingConfigs: [],
};
