export type InputSource = { kind: "inline"; json: string } | { kind: "file"; path: string };

export interface InputOverride {
  readonly kind: "flag" | "set";
  readonly path: string;
  readonly rawValue: string;
  readonly source: string;
}
