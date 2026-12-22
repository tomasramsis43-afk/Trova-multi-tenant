/**
 * The QR text of a Saudi simplified invoice (first phase): five tag-length-value fields in
 * base64. It is made on the till, so it prints offline.
 */
export function taxQrText(f: {
  seller: string;
  vatNumber: string;
  at: string;
  total: string;
  tax: string;
}): string {
  const bytes: number[] = [];
  // Seconds only, and always two decimals.
  const time = f.at.replace(/\.\d+Z$/, 'Z');
  const money = (v: string) => {
    const [whole, part = ''] = v.split('.');
    return `${whole}.${part.padEnd(2, '0')}`;
  };
  [f.seller, f.vatNumber, time, money(f.total), money(f.tax)].forEach((value, i) => {
    let v = new TextEncoder().encode(value);
    // One byte holds the length; only a very long name can pass it.
    while (v.length > 255) v = new TextEncoder().encode((value = value.slice(0, -1)));
    bytes.push(i + 1, v.length, ...v);
  });
  return btoa(String.fromCharCode(...bytes));
}
