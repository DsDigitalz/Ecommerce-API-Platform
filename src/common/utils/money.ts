/**
 * All currency calculations operate on integer minor units (e.g. kobo/cents)
 * to eliminate IEEE-754 floating-point rounding bugs.
 */
export function calculatePercentageDiscount(subtotalMinor: number, percentage: number): number {
  if (subtotalMinor <= 0 || percentage <= 0) return 0;
  const cappedPercentage = Math.min(100, percentage);
  return Math.round((subtotalMinor * cappedPercentage) / 100);
}

export function formatMinorToMajor(amountMinor: number, currency = 'NGN'): string {
  const major = (amountMinor / 100).toFixed(2);
  return `${currency} ${major}`;
}
