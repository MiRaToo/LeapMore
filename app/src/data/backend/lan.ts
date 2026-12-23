import { Capacitor, registerPlugin } from '@capacitor/core';
import { harmonyRequest } from '../../platform/network.ts';

// HA's LAN channel is distinct from both the HA admin connection and a
// standalone bearer-token backend. It has no fallback to either transport.
const invitation = /^lmi1\.([a-f0-9]{32})\.([a-f0-9]{64})$/;
const device = /^lmd1\.([a-f0-9]{32})\.([a-f0-9]{64})$/;
export const isLanInvitation = (code: string) => invitation.test(code);
export const isLanDevice = (code: string) => device.test(code);
export const reservedLanCode = (value: string) => /^lm[id]1\./i.test(value);
// Accept a single code copied from HA's formatted text. Never infer an
// address from the clipboard, select between two codes, or accept device keys.
export function pastedLanInvitation(text: string): string | null {
  if (!text || text.length > 2048) return null;
  const clean = text.replace(/[\u200b\u2060\ufeff]/g, '').trim();
  const compact = clean.replace(/\s/g, '');
  if (isLanInvitation(compact)) return compact;
  if (/[:：]\/\/|[?&#=]/.test(clean) || (compact.match(/lm[id]1\./gi) || []).length !== 1) return null;
  const match = /(?:^|[\s“‘「【(（：:`*])((?:lmi1\.)[a-f0-9.\s]+)(?=$|[”’」】)）。,，!！`*])/u.exec(clean);
  const code = match?.[1]?.replace(/\s/g, '');
  return code && isLanInvitation(code) ? code : null;
}

const limit = 17 * 1024 * 1024;
const nativeLan = registerPlugin<{
  probe(options: { base: string }): Promise<{ reachable: boolean }>;
  post(options: { base: string; body: string; timeoutMs: number }): Promise<{ data: string }>;
}>('LeapLan');

const diagnostics = new Set(['lan_redirect', 'lan_rejected', 'lan_endpoint', 'lan_timeout', 'lan_denied', 'lan_connect']);

// Transport failures are hints for the pairing UI only. They are never
// evidence that a grant was revoked or a vehicle command was processed.
export class LanDiagnostic extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export function canProbeLan() {
  return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('LeapLan');
}

// Optional, user-initiated HEAD. Never a prerequisite for pairing or a reason
// to grant access. No secret, device identity or body crosses the bridge.
export async function probeLan(address: string) {
  let base: string;
  try { base = lanAddress(address); } catch { throw new LanDiagnostic('lan_address'); }
  if (!canProbeLan()) throw new LanDiagnostic('lan_plugin');
  try {
    if ((await nativeLan.probe({ base })).reachable === true) return;
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && (code === 'lan_clock' || diagnostics.has(code))) throw new LanDiagnostic(code);
  }
  throw new LanDiagnostic('lan_unconfirmed');
}

function checkStatus(status: number) {
  if (status >= 300 && status < 400) throw new LanDiagnostic('lan_redirect');
  if (status === 400) throw new LanDiagnostic('lan_rejected');
  if (status === 404 || status === 405) throw new LanDiagnostic('lan_endpoint');
  if (status !== 200) throw new Error('unavailable');
}

export function lanAddress(value: string) {
  // Validate the original authority before URL can normalize ambiguous hosts.
  const match = typeof value === 'string' && !/[\x00-\x1f\x7f]/.test(value)
    && /^http:\/\/([0-9]{1,3}(?:\.[0-9]{1,3}){3})(?::([1-9][0-9]{0,4}))?\/?$/i.exec(value.trim());
  if (match && (!match[2] || Number(match[2]) <= 65535)) {
    const octets = match[1]!.split('.');
    // Virtual networks can use any unicast subnet. Keep non-server destinations out.
    const [a, b] = octets.map(Number);
    if (octets.every(n => String(Number(n)) === n && Number(n) <= 255) &&
        a! > 0 && a! < 224 && a !== 127 && !(a === 169 && b === 254)) {
      return new URL(value.trim()).origin;
    }
  }
  throw new Error('请使用 HA 的 IPv4 直连地址和实际端口。');
}

function base64(bytes: Uint8Array) {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(text);
}

function bytes(value: unknown) {
  if (typeof value !== 'string' || value.length % 4 || value.length > limit ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('invalid_response');
  const raw = atob(value);
  if (btoa(raw) !== value) throw new Error('invalid_response');
  const result = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) result[i] = raw.charCodeAt(i);
  return result;
}

async function transmit(base: string, body: string, timeoutMs: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (body.length > 160 * 1024) throw new Error('invalid_format');
  const url = base + '/api/leapmotor/lan/v1';
  // HA only accepts a narrow CORS header list. Use the fetch cache option
  // and the integration's no-store response instead of a custom request header.
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (Capacitor.getPlatform() === 'openharmony') {
    const response = await harmonyRequest({ method: 'POST', url, headers, body, timeoutMs, noRedirect: true });
    checkStatus(response.status);
    return response.data;
  }
  if (Capacitor.isNativePlatform()) {
    // CapacitorHttp can attach cookies from the WebView's HA session.
    if (!Capacitor.isPluginAvailable('LeapLan')) throw new LanDiagnostic('lan_plugin');
    try {
      return (await nativeLan.post({ base, body, timeoutMs })).data;
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && diagnostics.has(code)) throw new LanDiagnostic(code);
      throw new Error('unavailable');
    }
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, timeoutMs);
  try {
    const response = await fetch(url, { method: 'POST', headers, body, redirect: 'error', credentials: 'omit',
      signal: controller.signal, cache: 'no-store', referrerPolicy: 'no-referrer' });
    checkStatus(response.status);
    if (response.redirected || Number(response.headers.get('content-length')) > limit) {
      throw new Error('unavailable');
    }
    return await response.text();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

export async function lanRequest(url: string, secret: string, op: string, params: Record<string, unknown>, signal?: AbortSignal) {
  const base = lanAddress(url);
  const parsed = (op === 'pair' ? invitation : device).exec(secret);
  if (!parsed || base !== url || op === 'pair' && Object.hasOwn(params, 'code')) throw new Error('invalid_format');
  const id = parsed[1]!;
  const raw = Uint8Array.from(parsed[2]!.match(/../g)!, part => parseInt(part, 16));
  if (!globalThis.crypto?.subtle || typeof crypto.getRandomValues !== 'function') throw new LanDiagnostic('lan_crypto');
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const utf8 = new TextEncoder();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const nonce = base64(iv);
  const data = await crypto.subtle.encrypt({
    name: 'AES-GCM', iv, additionalData: utf8.encode('LeapMore/lan/v1/request/' + id),
  }, key, utf8.encode(JSON.stringify({ ts: Date.now(), op, params })));
  const body = JSON.stringify({ id, iv: nonce, data: base64(new Uint8Array(data)) });
  const text = await transmit(base, body, op === 'media/packages' ? 120_000 : 30_000, signal);
  signal?.throwIfAborted();
  if (typeof text !== 'string' || text.length > limit) throw new Error('invalid_response');
  const packet = JSON.parse(text);
  if (!packet || Object.keys(packet).length !== 2 || typeof packet.iv !== 'string' || packet.iv.length !== 16 ||
      packet.iv === nonce) throw new Error('invalid_response');
  const replyIv = bytes(packet.iv);
  if (replyIv.length !== 12) throw new Error('invalid_response');
  const clear = await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: replyIv, additionalData: utf8.encode('LeapMore/lan/v1/response/' + id + '/' + nonce),
  }, key, bytes(packet.data));
  signal?.throwIfAborted();
  const reply = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(clear));
  if (!reply || Object.keys(reply).length !== 1 || !Object.hasOwn(reply, 'result') && typeof reply.error?.code !== 'string') {
    throw new Error('invalid_response');
  }
  return reply as { result?: unknown; error?: { code: string } };
}
