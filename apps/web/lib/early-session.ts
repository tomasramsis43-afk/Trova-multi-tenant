// The two requests that open the app, started by an inline script before the bundles have
// loaded: the server is far and a slow phone takes long to run them.

const KEY = '__trovaEarly';
/** An answer older than this is not the session as it is now. */
const FRESH_MS = 60_000;

export const earlySessionScript = `try{var o={credentials:'same-origin',cache:'no-store'},w={at:Date.now()};['/v1/me','/v1/me/access'].forEach(function(p){w[p]=fetch(p,o);w[p].catch(function(){})});window.${KEY}=w}catch(e){}`;

export interface EarlySession {
  at: number;
  '/v1/me'?: Promise<Response>;
  '/v1/me/access'?: Promise<Response>;
}

/** Both answers leave the page on the first ask, so none is ever used twice. */
export function takeEarlySession(): EarlySession | null {
  if (typeof window === 'undefined') return null;
  const holder = window as unknown as { [KEY]?: EarlySession };
  const early = holder[KEY];
  delete holder[KEY];
  return early && Date.now() - early.at < FRESH_MS ? early : null;
}
