/** The shape of zeff-plugins' introspection-ext trail.mjs, for its test. */
type Step = { at: string; day?: string; kind: string; name: string; ref?: string; via?: string; ok?: number | boolean };
export function sittings(trail: Step[]): Step[][];
export function patterns(trail: Step[]): {
  sittings: number;
  routines: { steps: { kind: string; name: string; ref: string }[]; times: number; days: number }[];
  backForth: { a: { name: string; ref: string }; b: { name: string; ref: string }; times: number }[];
  undone: { kind: string; name: string; times: number }[];
  retried: { kind: string; name: string; times: number }[];
};
