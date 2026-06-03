/**
 * Round to a fixed number of decimals to drop double-precision display noise
 * (e.g. 3039.8284400000002 -> 3039.828). The stored values stay full precision;
 * this only tidies API output.
 */
export const round = (n: number, decimals: number): number => {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
};

/** kg -> tonnes, rounded to 3 decimals (1 kg). */
export const toTonnes = (kg: number): number => round(kg / 1000, 3);
