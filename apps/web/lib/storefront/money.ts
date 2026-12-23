import { currencyLabel, formatAmount } from '../format';

/** 1234.5 SAR -> "1,234.50 ر.س". Currencies with more decimals keep them. */
export function amountText(value: string): string {
  const frac = value.split('.')[1]?.replace(/0+$/, '').length ?? 0;
  return formatAmount(value, Math.max(2, frac));
}

export const moneyText = (value: string, currency: string) =>
  `${amountText(value)} ${currencyLabel(currency)}`;
