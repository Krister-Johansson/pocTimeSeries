/**
 * Transaction types — mirrors TRANSACTION_TYPE from @volvo/vce-package-site-serviceutils
 * used by vce-service-site-stockpile.
 *
 *  - PRODUCTION / SOURCEMATERIAL  → increase stock (positive amount)
 *  - DELIVERY                     → decreases stock (negative amount)
 *  - INVENTORY_CHECK              → an adjustment: sets an ABSOLUTE stock level
 *                                   (amount = 0, absoluteKg = the true level). This is
 *                                   our checkpoint that pins/bounds stock recompute.
 *
 * (NB: the "Acquired" tab in the UI is a value of the separate EventSourceType enum —
 *  a transaction's source/node type — not a transactionType.)
 */
export enum TransactionType {
  PRODUCTION = 'PRODUCTION',
  SOURCEMATERIAL = 'SOURCEMATERIAL',
  DELIVERY = 'DELIVERY',
  INVENTORY_CHECK = 'INVENTORY_CHECK',
}

/** The non-checkpoint flow types that aggregate into flow_bucket. */
export const FLOW_TYPES: readonly TransactionType[] = [
  TransactionType.PRODUCTION,
  TransactionType.SOURCEMATERIAL,
  TransactionType.DELIVERY,
] as const;

/** Types that decrease stock (stored with a negative amount). */
export const NEGATIVE_FLOW_TYPES: readonly TransactionType[] = [
  TransactionType.DELIVERY,
] as const;

/** Apply the sign convention for a flow type to a magnitude (DELIVERY → negative). */
export function signedAmount(type: TransactionType, amount: number): number {
  return NEGATIVE_FLOW_TYPES.includes(type)
    ? -Math.abs(amount)
    : Math.abs(amount);
}
