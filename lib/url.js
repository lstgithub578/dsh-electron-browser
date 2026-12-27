/**
 * Normalize user/model supplied navigation targets into URLs Electron can load.
 * Bare hosts default to HTTPS, except loopback hosts (localhost, 127.0.0.1,
 * [::1], 0.0.0.0), with or without a port, which default to HTTP.
 */
export function normalizeUrl(raw) {
  if (typeof raw !== 'string') throw new Error('url must be a string.');
  let input = raw.trim();
  if (input === '') throw new Error('url must not be empty.');

  if (/^(https?|file|about|data):/i.test(input)) {
    if (/^(https?):/i.test(input)) {
      let parsed;
      try {
        parsed = new URL(input);
      } catch {
        throw new Error(`Invalid URL: ${raw}`);
      }
      if (!parsed.hostname) throw new Error(`Invalid URL (missing host): ${raw}`);
      return parsed.href;
    }
    return input;
  }
  if (/^\/\//.test(input)) return normalizeUrl(`https:${input}`);
  if (/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:[/?#]|$)/i.test(input)) {
    return normalizeUrl(`http://${input}`);
  }
  if (/^[a-z0-9.-]+\.[a-z]{2,}:\d+(?:[/?#]|$)/i.test(input)) {
    return normalizeUrl(`https://${input}`);
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(input)) {
    throw new Error(`Unsupported URL scheme in "${raw}". Use http, https, file, about, or data URLs.`);
  }
  return normalizeUrl(`https://${input}`);
}

export const NAVIGATION_PROTOCOLS = new Set(['http:', 'https:', 'file:', 'about:', 'data:']);
