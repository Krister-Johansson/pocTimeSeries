/**
 * Builds the material / zone / stockpile WHERE predicates shared by the read
 * queries in `query.repository.ts`. Keeping them in one place avoids drift
 * between the (otherwise identical) flow / stock / carry-in / current-stock /
 * drift filters.
 *
 * `material` is a required filter (`col = ANY($n)`); `zone` and `stockpile` are
 * optional (`$n IS NULL OR col = ANY($n)`) so the SQL stays static regardless of
 * whether the caller passed a filter. Set `materialRequired: false` to make the
 * material filter optional too (used by the drift check, which can scan all piles).
 *
 * Column names and parameter positions are passed in because the same logical
 * scope is applied to different tables (snake_case bucket columns vs the quoted
 * `Stockpile` / `MaterialTransaction` columns) at different `$n` positions.
 */
export interface ScopeColumns {
  material: string;
  zone: string;
  stockpile: string;
}

export interface ScopeParams {
  material: number;
  zone: number;
  stockpile: number;
}

export function buildScope(
  cols: ScopeColumns,
  params: ScopeParams,
  opts: { materialRequired?: boolean } = {},
): string {
  const { materialRequired = true } = opts;
  const arr = (i: number) => `$${i}::text[]`;
  const optional = (col: string, i: number) =>
    `(${arr(i)} IS NULL OR ${col} = ANY(${arr(i)}))`;
  const material = materialRequired
    ? `${cols.material} = ANY(${arr(params.material)})`
    : optional(cols.material, params.material);
  return [
    material,
    optional(cols.zone, params.zone),
    optional(cols.stockpile, params.stockpile),
  ].join('\n        AND ');
}
