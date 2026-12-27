/**
 * Small dependency-free Chrome DevTools Protocol client over the Node 22
 * global WebSocket. One connection targets one page.
 */

function abortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error('Electron browser operation aborted.');
  error.name = 'AbortError';
  return error;
}

function decodeMessage(data) {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data);
  if (typeof Blob !== 'undefined' && data instanceof Blob) return data.text();
  return String(data);
}

export class CdpClient {
  /**
   * @param {string} url - page or browser WebSocket debugger URL.
   * @param {{onEvent?: (method: string, params: Record<string, any>) => void}} options
   */
  constructor(url, options = {}) {
    this.url = url;
    this.onEvent = options.onEvent ?? null;
    /** @type {Map<number, {resolve: Function, reject: Function}>} */
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
    this.closeReason = '';
    this.ws = new WebSocket(url);
    this.ready = new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve();
      };
      this.ws.addEventListener('open', () => finish());
      this.ws.addEventListener('error', () => finish(new Error('Could not connect to the Electron DevTools endpoint.')));
      this.ws.addEventListener('close', (event) => finish(new Error(`Electron DevTools connection closed before it opened (code ${event.code}).`)));
    });
    // Avoid an unhandled rejection when callers check `ready` after close.
    this.ready.catch(() => {});

    this.ws.addEventListener('message', (event) => {
      void this.#handleMessage(event.data);
    });
    this.ws.addEventListener('close', (event) => {
      this.closed = true;
      this.closeReason = event.reason || `connection closed (code ${event.code})`;
      for (const [, entry] of this.pending) {
        entry.reject(new Error(`Electron browser connection closed: ${this.closeReason}`));
      }
      this.pending.clear();
    });
    this.ws.addEventListener('error', () => {
      // The close event that follows carries the useful cleanup; pending calls
      // are rejected there.
    });
  }

  /** Wait for the WebSocket handshake. */
  async open(signal) {
    if (!signal) {
      await this.ready;
      return;
    }
    if (signal.aborted) throw abortError(signal);
    await new Promise((resolve, reject) => {
      const onAbort = () => reject(abortError(signal));
      signal.addEventListener('abort', onAbort, { once: true });
      this.ready.then(
        () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  /**
   * Send one CDP command.
   * @param {string} method
   * @param {Record<string, any>} [params]
   * @param {{timeoutMs?: number, signal?: AbortSignal}} [options]
   */
  send(method, params = {}, options = {}) {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`Electron browser is not connected${this.closeReason ? `: ${this.closeReason}` : '.'}`));
    }
    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? 30_000;
    const { signal } = options;

    return new Promise((resolve, reject) => {
      let timer;
      let onAbort;
      const cleanup = () => {
        clearTimeout(timer);
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      };
      const entry = {
        resolve: (value) => {
          cleanup();
          resolve(value);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
      };
      this.pending.set(id, entry);
      timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          cleanup();
          reject(new Error(`Electron browser command timed out after ${timeoutMs} ms: ${method}`));
        }
      }, timeoutMs);
      timer.unref?.();

      if (signal) {
        onAbort = () => {
          if (this.pending.delete(id)) {
            cleanup();
            reject(abortError(signal));
          }
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        if (this.pending.delete(id)) {
          cleanup();
          reject(error);
        }
      }
    });
  }

  /** Close the WebSocket and reject in-flight commands. */
  close() {
    if (this.closed) return;
    try {
      this.ws.close();
    } catch {
      // Already closed.
    }
    this.closed = true;
    for (const [, entry] of this.pending) {
      entry.reject(new Error('Electron browser connection closed.'));
    }
    this.pending.clear();
  }

  async #handleMessage(data) {
    let text;
    try {
      text = await decodeMessage(data);
    } catch {
      return;
    }
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof message.id === 'number') {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.error) {
        const error = new Error(`CDP command failed (${message.error.code ?? 'error'}): ${message.error.message ?? 'unknown error'}${message.error.data ? ` — ${message.error.data}` : ''}`);
        error.code = message.error.code;
        entry.reject(error);
      } else {
        entry.resolve(message.result ?? {});
      }
      return;
    }
    if (typeof message.method === 'string' && this.onEvent) {
      try {
        this.onEvent(message.method, message.params ?? {});
      } catch {
        // Event consumers must never break the protocol reader.
      }
    }
  }
}
