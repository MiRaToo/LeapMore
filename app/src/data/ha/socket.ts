import { NetworkError } from '../../platform/network.ts';
import { normalizeAddress, withHAToken } from './client.ts';
import type { HAConfig } from './schema.ts';

export class ArchiveError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code === 'unauthorized' ? '零跑档案需要 HA 管理员授权。' :
      code === 'unknown_command' ? '服务器未提供零跑原始档案接口。' : '零跑档案暂不可用或返回的档案范围不一致。');
    this.code = code;
  }
}

class Socket {
  private id = 0;
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private ws: WebSocket;
  private cleanup?: () => void;
  constructor(ws: WebSocket) { this.ws = ws; }

  static async connect(config: HAConfig, access: string, signal?: AbortSignal) {
    const proxy = import.meta.env?.VITE_HA_DEV_PROXY_ORIGIN;
    const server = normalizeAddress(config.url);
    const url = new URL(server === proxy && typeof location !== 'undefined'
      ? location.origin + '/__ha/api/websocket' : server + '/api/websocket');
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(url);
    const socket = new Socket(ws);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new NetworkError(0)); socket.close(); }, 15_000);
      const fail = (error: Error) => { clearTimeout(timer); socket.cleanup?.(); reject(error); socket.rejectAll(error); };
      ws.onerror = () => fail(new NetworkError(0));
      ws.onclose = () => fail(new NetworkError(0));
      const abort = () => { fail(new NetworkError(0)); socket.close(); };
      signal?.addEventListener('abort', abort, { once: true });
      socket.cleanup = () => signal?.removeEventListener('abort', abort);
      if (signal?.aborted) { abort(); return; }
      ws.onmessage = ({ data }) => {
        let value;
        try { value = JSON.parse(data); } catch { return; }
        if (value.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: access }));
        if (value.type === 'auth_invalid') { fail(new NetworkError(401)); socket.close(); }
        if (value.type === 'auth_ok') { clearTimeout(timer); resolve(); }
        const reply = socket.pending.get(value.id);
        if (!reply) return;
        socket.pending.delete(value.id);
        if (value.success) reply.resolve(value.result);
        else reply.reject(new ArchiveError(String(value.error?.code ?? 'invalid_response')));
      };
    });
    return socket;
  }

  command<T>(type: string, data: Record<string, unknown> = {}): Promise<T> {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new NetworkError(0));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timeoutMs = type.endsWith('/media/packages') ? 120_000 : type.includes('/history/') || type.includes('/statistics/') ? 45_000 : 25_000;
      const timeout = setTimeout(() => { this.pending.delete(id); reject(new NetworkError(0)); }, timeoutMs);
      this.pending.set(id, {
        resolve: result => { clearTimeout(timeout); resolve(result as T); },
        reject: error => { clearTimeout(timeout); reject(error); },
      });
      const command = /^v[12]\//.test(type) ? 'leapmotor/sync/' + type : type;
      try { this.ws.send(JSON.stringify({ ...data, id, type: command })); }
      catch { clearTimeout(timeout); this.pending.delete(id); reject(new NetworkError(0)); }
    });
  }

  private rejectAll(error: Error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
  close() { this.cleanup?.(); this.rejectAll(new NetworkError(0)); this.ws.close(); }
}

export async function usingHASocket<T>(config: HAConfig, fn: (socket: Socket) => Promise<T>, signal?: AbortSignal) {
  return withHAToken(config, async access => {
    signal?.throwIfAborted();
    const socket = await Socket.connect(config, access, signal);
    try { return await fn(socket); } finally { socket.close(); }
  });
}
