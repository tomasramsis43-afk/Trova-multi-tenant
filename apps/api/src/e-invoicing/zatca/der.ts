/** The few pieces of ASN.1 DER that a certificate request and a certificate need. */

function length(n: number): Buffer {
  if (n < 128) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let rest = n; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function tlv(tag: number, ...content: Buffer[]): Buffer {
  const value = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), length(value.length), value]);
}

export const sequence = (...items: Buffer[]) => tlv(0x30, ...items);
export const setOf = (...items: Buffer[]) => tlv(0x31, ...items);
export const utf8 = (text: string) => tlv(0x0c, Buffer.from(text, 'utf8'));
export const printable = (text: string) => tlv(0x13, Buffer.from(text, 'ascii'));
export const octets = (value: Buffer) => tlv(0x04, value);
export const bits = (value: Buffer) => tlv(0x03, Buffer.from([0]), value);

export function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const bytes = [a! * 40 + b!];
  for (const part of rest) {
    const chunk = [part & 0x7f];
    for (let r = part >> 7; r > 0; r >>= 7) chunk.unshift((r & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

/** The contents of the elements directly inside a constructed element. */
export function children(der: Buffer): Buffer[] {
  const read = (at: number) => {
    let cursor = at + 1;
    let size = der[cursor++]!;
    if (size & 0x80) {
      const count = size & 0x7f;
      size = 0;
      for (let i = 0; i < count; i++) size = size * 256 + der[cursor++]!;
    }
    const end = cursor + size;
    if (!(end <= der.length)) throw new Error('Truncated DER');
    return { start: cursor, end };
  };
  const outer = read(0);
  const out: Buffer[] = [];
  for (let at = outer.start; at < outer.end;) {
    const { start, end } = read(at);
    out.push(der.subarray(start, end));
    at = end;
  }
  return out;
}
