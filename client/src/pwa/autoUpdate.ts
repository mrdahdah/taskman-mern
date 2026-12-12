// Public, read-only pages hold no unsaved work, so a new version of the app is applied at once there instead of
// waiting for the "New version available" banner. Returning visitors of the quality page would otherwise keep
// seeing the evidence bundled into the previous build until they click Reload.
const PUBLIC_READ_ONLY = new Set(['/', '/login', '/signup', '/quality']);

/** True when a waiting service worker update can be applied without asking (the page has nothing to lose). */
export const shouldAutoUpdate = (pathname: string): boolean => {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return PUBLIC_READ_ONLY.has(path);
};
