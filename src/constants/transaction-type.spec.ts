import { signedAmount, TransactionType } from './transaction-type';

describe('signedAmount', () => {
  it('stores DELIVERY (outflow) as negative regardless of input sign', () => {
    expect(signedAmount(TransactionType.DELIVERY, 50)).toBe(-50);
    expect(signedAmount(TransactionType.DELIVERY, -50)).toBe(-50);
  });

  it('stores PRODUCTION/SOURCEMATERIAL as positive', () => {
    expect(signedAmount(TransactionType.PRODUCTION, 50)).toBe(50);
    expect(signedAmount(TransactionType.PRODUCTION, -50)).toBe(50);
    expect(signedAmount(TransactionType.SOURCEMATERIAL, 12.5)).toBe(12.5);
  });
});
