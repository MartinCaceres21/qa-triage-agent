export const FEE_FIXED_USD = 2.99;
export const FEE_PERCENT = 0.01;
export const MIN_AMOUNT_USD = 1;
export const MAX_AMOUNT_USD = 2999;

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function quote(amountUsd: number, rate: number) {
  const fee = round2(FEE_FIXED_USD + amountUsd * FEE_PERCENT);
  const receiveMxn = round2((amountUsd - fee) * rate);
  return { amountUsd, fee, rate, receiveMxn };
}

export function validateAmount(amount: unknown): string | null {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return "amount must be a number";
  if (amount < MIN_AMOUNT_USD) return `amount must be at least ${MIN_AMOUNT_USD} USD`;
  if (amount > MAX_AMOUNT_USD) return `amount must be at most ${MAX_AMOUNT_USD} USD`;
  return null;
}
