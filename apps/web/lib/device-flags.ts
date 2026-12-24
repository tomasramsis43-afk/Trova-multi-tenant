/** Small choices remembered on this device only. They decide what is shown, never what is allowed. */
export function readFlag(name: string, companyId: string): boolean {
  try {
    return window.localStorage.getItem(`trova-${name}:${companyId}`) !== null;
  } catch {
    return false;
  }
}

export function writeFlag(name: string, companyId: string, on: boolean): void {
  try {
    const key = `trova-${name}:${companyId}`;
    if (on) window.localStorage.setItem(key, '1');
    else window.localStorage.removeItem(key);
  } catch {
    // Storage is blocked: the choice lasts until the page is closed.
  }
}
