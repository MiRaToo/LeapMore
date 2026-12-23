export type PairingInvitation = { kind: 'server' | 'ha'; url: string; code: string };

// Only complete text typed into a connection form. Invitations and stored URLs
// must still pass the strict parsers unchanged.
export function completeAddress(value: string, scheme: 'http' | 'https') {
  const raw = value.trim();
  if (!raw || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || /^https?:/i.test(raw)) return raw;
  return scheme + '://' + raw.replace(/^\/\//, '');
}

export function pairingAddress(value: string) {
  if (typeof value !== 'string' || !/^https?:\/\/[^/\s]/i.test(value.trim()) || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('需要 HTTPS 后端地址。');
  }
  const raw = value.trim();
  const authority = raw.slice(raw.indexOf('//') + 2).split('/')[0];
  // Check the original authority too. URL normalizes empty credentials, short
  // IPv4 notation, and escaped host names before exposing its components.
  if (/[@%]/.test(authority) || authority.endsWith(':') || /\s/.test(raw)) throw new Error('需要 HTTPS 后端地址。');
  const address = new URL(raw);
  const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/i.test(authority);
  if (address.port === '0' || address.username || address.password || /[?#\\]/.test(value) || /%2f|%5c/i.test(address.pathname) ||
      address.protocol !== 'https:' && !(local && address.protocol === 'http:')) throw new Error('需要 HTTPS 后端地址。');
  return address.href.replace(/\/+$/, '');
}

export function parseInvitation(value: string): PairingInvitation | null {
  try {
    if (value.length > 4096 || !value.startsWith('com.leapmore.app://pair#')) return null;
    const params = new URLSearchParams(value.slice(value.indexOf('#') + 1));
    // Invitations may prefill a device code, never a platform credential.
    if ([...params].length !== 3 || ['kind', 'url', 'code'].some(key => params.getAll(key).length !== 1)) return null;
    const kind = params.get('kind');
    const code = params.get('code') ?? '';
    if (kind !== 'server' && kind !== 'ha' || !/^[A-Za-z0-9._~-]{6,256}$/.test(code)) return null;
    return { kind, url: pairingAddress(params.get('url')!), code };
  } catch { return null; }
}

// Keep the one-time code out of the router, browser history, logs and persisted settings.
let pending: PairingInvitation | null = null;
let timeout: ReturnType<typeof setTimeout> | undefined;
export function receiveInvitation(value: string) {
  const invitation = parseInvitation(value);
  if (!invitation) return false;
  pending = invitation;
  clearTimeout(timeout);
  timeout = setTimeout(() => { pending = null; }, 300_000);
  return true;
}
export function takeInvitation() {
  const invitation = pending;
  pending = null;
  clearTimeout(timeout);
  return invitation;
}
