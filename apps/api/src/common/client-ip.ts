import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

/**
 * The caller's address, for rate limits. Behind the web proxy, req.ip is the proxy
 * itself, so the proxy reports the real address and proves who it is with a shared secret.
 */
export function clientIp(
  req: { ip?: string | undefined; header(name: string): string | undefined },
  secret: string | undefined,
): string {
  const reported = req.header('x-trova-client-ip');
  const given = Buffer.from(req.header('x-trova-proxy-secret') ?? '');
  const expected = Buffer.from(secret ?? '');
  const trusted =
    expected.length > 0 && given.length === expected.length && timingSafeEqual(given, expected);
  return trusted && reported && isIP(reported) ? reported : (req.ip ?? 'unknown');
}
