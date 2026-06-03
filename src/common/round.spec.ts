import { round, toTonnes } from './round';

describe('round', () => {
  it('drops float display noise', () => {
    expect(round(3039.8284400000002, 3)).toBeCloseTo(3039.828, 5);
    expect(round(1.005, 2)).toBeCloseTo(1.0, 5);
    expect(round(-12.3456, 2)).toBeCloseTo(-12.35, 5);
  });
});

describe('toTonnes', () => {
  it('converts kg to tonnes at 3 decimals (1 kg)', () => {
    expect(toTonnes(3039828.44)).toBeCloseTo(3039.828, 5);
    expect(toTonnes(1500)).toBeCloseTo(1.5, 5);
    expect(toTonnes(0)).toBe(0);
  });
});
