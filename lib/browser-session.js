/**
 * One Electron browser window and its CDP session. This module has no DSH
 * imports so it can be tested independently with plain Node + Electron.
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, promises as fs, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpClient } from './cdp-client.js';
import { resolveDownloadsDirectory } from './downloads-dir.js';
import { parseKeyCombo, modifierMask } from './keys.js';
import {
  collectPageSnapshot,
  fillElement,
  locateElementPoint,
  readElementRect,
  readPageInfo,
  readText,
  scrollPage,
} from './page-scripts.js';
import { normalizeUrl } from './url.js';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ENTRY = path.resolve(MODULE_DIR, '..', 'electron-app', 'main.cjs');
const LAUNCH_TIMEOUT_MS = 25_000;
const DEFAULT_NAVIGATION_TIMEOUT_MS = 20_000;
const DEFAULT_ACTION_TIMEOUT_MS = 10_000;
const MAX_EVAL_CHARS = 16_000;
const MAX_SCREENSHOT_SIDE = 16_000;
const MAX_SCREENSHOT_PIXELS = 40_000_000;
const BUTTON_BITS = { left: 1, right: 2, middle: 4 };
const VALID_BUTTONS = new Set(Object.keys(BUTTON_BITS));

function abortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error('Electron browser operation aborted.');
  error.name = 'AbortError';
  return error;
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function appendTail(current, chunk) {
  return (current + chunk.toString('utf8')).slice(-16_000);
}

function tailSuffix(tail) {
  const text = tail.trim();
  if (!text) return '';
  return `\nElectron output (tail):\n${text.slice(-2000)}`;
}

function readPngSize(buffer) {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buffer.length < 24 || !signature.every((byte, index) => buffer[index] === byte)) {
    throw new Error('Electron returned a screenshot that is not a valid PNG.');
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function createScreenshotFileName() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `electron-screenshot-${stamp}-${randomBytes(3).toString('hex')}.png`;
}

/**
 * Build an async page expression that accepts either one JavaScript expression
 * or a statement body (with optional `return` and top-level `await`). Expression
 * syntax is detected with a host-side parse-only compile (nothing is executed
 * on the host), so statements such as `throw` or `return` are not sent as an
 * invalid parenthesized expression.
 */
export function buildEvaluateExpression(script) {
  const raw = String(script ?? '').trim();
  if (raw === '') throw new Error('script must not be empty.');
  let expression = raw.endsWith(';') ? raw.slice(0, -1) : raw;
  let isExpression = true;
  try {
    // Parse-only: compiling an async arrow that returns the candidate expression
    // accepts top-level await and rejects statement-only scripts. Nothing runs.
    new Function(`return (async () => (\n${expression}\n));`);
  } catch {
    isExpression = false;
  }
  const inner = isExpression ? `return await (\n${expression}\n);` : raw;
  return `(async () => {
    const __dshValue = await (async () => {
${inner}
    })();
    if (typeof __dshValue === 'undefined') return { kind: 'undefined' };
    if (typeof Node !== 'undefined' && __dshValue instanceof Node) {
      return { kind: 'json', value: __dshValue.nodeType === 1
        ? String(__dshValue.outerHTML || '').slice(0, 5000)
        : String(__dshValue.textContent || '').slice(0, 5000) };
    }
    if (typeof __dshValue === 'function') return { kind: 'json', value: String(__dshValue) };
    if (typeof __dshValue === 'bigint') return { kind: 'json', value: String(__dshValue) };
    try {
      const __dshJson = JSON.stringify(__dshValue);
      return { kind: 'json', value: __dshJson === undefined ? String(__dshValue) : JSON.parse(__dshJson) };
    } catch {
      return { kind: 'json', value: String(__dshValue) };
    }
  })()`;
}

/** Resolve the Electron executable from config, env, or the installed electron package. */
export function resolveElectronExecutable(configuredPath) {
  const candidates = [];
  if (typeof configuredPath === 'string' && configuredPath.trim() !== '') candidates.push(configuredPath.trim());
  if (typeof process.env.DSH_ELECTRON_PATH === 'string' && process.env.DSH_ELECTRON_PATH.trim() !== '') {
    candidates.push(process.env.DSH_ELECTRON_PATH.trim());
  }
  for (const candidate of candidates) {
    let resolved = path.resolve(candidate);
    try {
      if (existsSync(resolved) && statSync(resolved).isDirectory()) {
        resolved = path.join(resolved, process.platform === 'win32' ? 'electron.exe' : 'electron');
      }
      if (existsSync(resolved)) return resolved;
    } catch {
      // Try the next candidate.
    }
  }
  try {
    const resolved = createRequire(import.meta.url)('electron');
    if (typeof resolved === 'string' && existsSync(resolved)) return resolved;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      'Electron runtime is not available. Run "npm install" in the dsh-electron-browser plugin directory, then either '
      + 'run "npx install-electron" to download Electron once, or set the electronPath plugin config (or DSH_ELECTRON_PATH) '
      + `to an Electron executable. ${detail}`,
    );
  }
  throw new Error(
    'Electron runtime was found but its executable is missing. In the dsh-electron-browser plugin directory run '
    + '"npx install-electron", or set the electronPath plugin config (or DSH_ELECTRON_PATH) to an Electron executable.',
  );
}

export class BrowserSession {
  /**
   * @param {{
   *   electronPath?: string,
   *   screenshotDir?: string,
   *   showWindow?: boolean,
   *   logger?: {info?: Function, warn?: Function, error?: Function},
   * }} [options]
   */
  constructor(options = {}) {
    this.configuredElectronPath = options.electronPath;
    // Screenshots land directly in the user's Downloads folder by default.
    // The temporary Electron profile below still lives under os.tmpdir().
    this.screenshotDir = options.screenshotDir || resolveDownloadsDirectory();
    this.showWindow = options.showWindow !== false;
    this.logger = options.logger ?? null;

    this.child = null;
    this.cdp = null;
    this.profileDir = null;
    this.stderrTail = '';
    this.stdoutTail = '';
    this.lastDialog = null;
    this.dialogSeq = 0;
    this.disposed = false;
    this.queue = Promise.resolve();
    this.eventWaiters = new Set();
    this.closingPromise = null;
  }

  /** Serialize all browser operations; only one action touches the page at a time. */
  enqueue(task) {
    if (this.disposed) return Promise.reject(new Error('Electron browser has been closed.'));
    const execute = async () => {
      const dialogBefore = this.dialogSeq;
      const result = await task();
      // Report any alert/confirm/prompt raised while this action ran, unless
      // the action already attached its own dialog record.
      if (result && typeof result === 'object' && !Array.isArray(result)
        && this.dialogSeq !== dialogBefore && result.dialog === undefined) {
        return { ...result, dialog: this.lastDialog };
      }
      return result;
    };
    const run = this.queue.then(execute, execute);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  // ---------------------------------------------------------------- launching

  async #ensureReady(signal) {
    this.#throwIfAborted(signal);
    if (this.cdp && !this.cdp.closed && this.child && this.child.exitCode === null) return false;
    if (this.child || this.cdp || this.profileDir) await this.#closeInternal();
    this.#throwIfAborted(signal);
    await this.#launch(signal);
    return true;
  }

  #throwIfAborted(signal) {
    if (signal?.aborted) throw abortError(signal);
    if (this.disposed) throw new Error('Electron browser has been closed.');
  }

  async #launch(signal) {
    const executable = resolveElectronExecutable(this.configuredElectronPath);
    const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-electron-browser-profile-'));
    this.#throwIfAborted(signal);

    const env = { ...process.env };
    // DSH Desktop itself runs inside Electron and launches its shells with this
    // flag set. Inheriting it would make our Electron child behave as Node.
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_NO_ATTACH_CONSOLE;

    const args = [
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-component-update',
      '--disable-sync',
      APP_ENTRY,
      `--dsh-parent-pid=${process.pid}`,
      ...(this.showWindow ? [] : ['--dsh-hidden']),
    ];

    let child;
    try {
      child = spawn(executable, args, {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: false,
        detached: false,
      });
    } catch (error) {
      await this.#cleanupProfile(profileDir);
      throw new Error(`Could not start Electron at "${executable}": ${error instanceof Error ? error.message : String(error)}`);
    }
    this.child = child;
    this.profileDir = profileDir;
    this.stderrTail = '';
    this.stdoutTail = '';
    this.lastDialog = null;
    child.stdin?.on('error', () => {});

    child.once('exit', (code, exitSignal) => {
      this.#handleChildExit(child, profileDir, code, exitSignal);
    });

    const devtoolsUrl = await new Promise((resolve, reject) => {
      let settled = false;
      let timer;
      const finish = (error, url) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.off('exit', onExit);
        child.off('error', onError);
        if (error) reject(error);
        else resolve(url);
      };
      const scan = () => {
        const match = `${this.stderrTail}\n${this.stdoutTail}`.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) finish(null, match[1]);
      };
      const onExit = (code, exitSignal) => {
        finish(new Error(
          `Electron exited before its browser was ready (${exitSignal ?? `exit code ${code}`}).`
          + `${tailSuffix(this.stderrTail || this.stdoutTail)}`,
        ));
      };
      const onError = (error) => {
        finish(new Error(
          `Could not start Electron at "${executable}": ${error instanceof Error ? error.message : String(error)}`,
        ));
      };
      timer = setTimeout(() => {
        finish(new Error(
          `Electron launched but its DevTools endpoint did not become ready within ${LAUNCH_TIMEOUT_MS} ms.`
          + `${tailSuffix(this.stderrTail || this.stdoutTail)}`,
        ));
      }, LAUNCH_TIMEOUT_MS);
      timer.unref?.();
      child.on('exit', onExit);
      child.on('error', onError);
      child.stderr.on('data', (chunk) => {
        this.stderrTail = appendTail(this.stderrTail, chunk);
        scan();
      });
      child.stdout.on('data', (chunk) => {
        this.stdoutTail = appendTail(this.stdoutTail, chunk);
        scan();
      });
      scan();
    }).catch(async (error) => {
      await this.#abortLaunch(child, profileDir);
      throw error;
    });

    this.#throwIfAborted(signal);

    try {
      const port = new URL(devtoolsUrl).port;
      if (!port) throw new Error('Electron DevTools endpoint did not include a port.');
      const target = await this.#waitForPageTarget(port, signal);
      this.cdp = new CdpClient(target.webSocketDebuggerUrl, {
        onEvent: (method, params) => this.#handleEvent(method, params),
      });
      await this.cdp.open(signal);
      this.#throwIfAborted(signal);
      await this.cdp.send('Page.enable', {}, { timeoutMs: 5000, signal });
      await this.cdp.send('Runtime.enable', {}, { timeoutMs: 5000, signal });
      try {
        await this.cdp.send('Page.bringToFront', {}, { timeoutMs: 3000, signal });
      } catch {
        // Bringing the window to front is best-effort.
      }
      this.logger?.info?.('Electron browser window is ready.');
    } catch (error) {
      await this.#abortLaunch(child, profileDir);
      throw error;
    }
  }

  async #abortLaunch(child, profileDir) {
    try {
      this.cdp?.close();
    } catch {}
    this.cdp = null;
    if (this.child === child) {
      this.child = null;
      this.profileDir = null;
    }
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill();
      } catch {}
      await this.#waitForExit(child, 2000);
    }
    await this.#cleanupProfile(profileDir);
  }

  async #waitForPageTarget(port, signal) {
    const deadline = Date.now() + 12_000;
    let lastError = null;
    while (Date.now() < deadline) {
      this.#throwIfAborted(signal);
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
        if (response.ok) {
          const targets = await response.json();
          const pages = targets.filter((target) => target && target.type === 'page'
            && typeof target.webSocketDebuggerUrl === 'string'
            && !String(target.url || '').startsWith('devtools://'));
          if (pages.length > 0) return pages[0];
        }
      } catch (error) {
        lastError = error;
      }
      await delay(200, signal);
    }
    throw new Error(
      'Electron launched, but no browser page target became available.'
      + `${lastError ? ` ${lastError instanceof Error ? lastError.message : String(lastError)}` : ''}`,
    );
  }

  #handleChildExit(child, profileDir, code, exitSignal) {
    void this.#cleanupProfile(profileDir);
    if (this.child !== child) return;
    const unexpected = !this.disposed && !this.closingPromise;
    this.child = null;
    this.profileDir = null;
    for (const waiter of [...this.eventWaiters]) {
      this.#settleWaiter(waiter, new Error('Electron browser window was closed.'));
    }
    if (this.cdp) {
      this.cdp.close();
      this.cdp = null;
    }
    if (unexpected) {
      this.logger?.info?.(`Electron browser window closed (${exitSignal ?? `exit code ${code}`}).`);
    }
  }

  async #waitForExit(child, timeoutMs) {
    if (child.exitCode !== null || child.signalCode !== null) return true;
    return new Promise((resolve) => {
      let timer;
      const onExit = () => {
        clearTimeout(timer);
        resolve(true);
      };
      timer = setTimeout(() => {
        child.off('exit', onExit);
        resolve(false);
      }, timeoutMs);
      timer.unref?.();
      child.once('exit', onExit);
    });
  }

  async #cleanupProfile(profileDir) {
    if (!profileDir) return;
    try {
      await fs.rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A locked temporary profile is harmless; the OS temp cleaner removes it.
    }
  }

  async #closeInternal() {
    if (this.closingPromise) return this.closingPromise;
    this.closingPromise = (async () => {
      const child = this.child;
      const profileDir = this.profileDir;
      if (!child && !profileDir) return;
      try {
        if (this.cdp && !this.cdp.closed) {
          await this.cdp.send('Browser.close', {}, { timeoutMs: 1200 });
        }
      } catch {
        // Fall back to terminating the process.
      }
      if (child) {
        let exited = await this.#waitForExit(child, 1800);
        if (!exited) {
          try {
            child.kill();
          } catch {}
          exited = await this.#waitForExit(child, 2500);
        }
        if (!exited && process.platform === 'win32') {
          // Terminate the whole process tree as a last resort.
          await new Promise((resolve) => {
            try {
              const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
              killer.once('exit', resolve);
              killer.once('error', resolve);
            } catch {
              resolve();
            }
          });
        }
      }
      if (this.cdp) {
        this.cdp.close();
        this.cdp = null;
      }
      this.child = null;
      this.profileDir = null;
      for (const waiter of [...this.eventWaiters]) {
        this.#settleWaiter(waiter, new Error('Electron browser was closed.'));
      }
      await this.#cleanupProfile(profileDir);
    })().finally(() => {
      this.closingPromise = null;
    });
    return this.closingPromise;
  }

  // ------------------------------------------------------------- CDP plumbing

  #handleEvent(method, params) {
    if (method === 'Page.javascriptDialogOpening') {
      this.lastDialog = {
        type: params.type || 'alert',
        message: params.message || '',
        defaultPrompt: params.defaultPrompt || '',
        url: params.url || '',
      };
      this.dialogSeq += 1;
      // Alerts and confirmations would otherwise block every later CDP command.
      this.cdp?.send('Page.handleJavaScriptDialog', { accept: true }, { timeoutMs: 3000 }).catch(() => {});
    }
    for (const waiter of [...this.eventWaiters]) {
      if (waiter.method === method) this.#settleWaiter(waiter, null, params);
    }
  }

  #createEventWaiter(method, timeoutMs) {
    const waiter = { method, timer: null, resolve: null, reject: null };
    const promise = new Promise((resolve, reject) => {
      waiter.resolve = resolve;
      waiter.reject = reject;
      this.eventWaiters.add(waiter);
      waiter.timer = setTimeout(() => {
        if (this.eventWaiters.delete(waiter)) {
          reject(new Error(`Timed out waiting for ${method}.`));
        }
      }, timeoutMs);
      waiter.timer.unref?.();
    });
    // Mark rejections as observed even if a caller decides to ignore them later.
    promise.catch(() => {});
    return {
      promise,
      cancel: () => this.#settleWaiter(waiter, new Error(`Cancelled waiting for ${method}.`)),
    };
  }

  #settleWaiter(waiter, error, params) {
    if (!this.eventWaiters.delete(waiter)) return;
    if (waiter.timer) clearTimeout(waiter.timer);
    if (error) waiter.reject(error);
    else waiter.resolve(params);
  }

  #cdp() {
    if (!this.cdp || this.cdp.closed) throw new Error('Electron browser is not running. It will be relaunched on the next action.');
    return this.cdp;
  }

  async #evaluateRaw(expression, { timeoutMs = 10_000, signal } = {}) {
    const result = await this.#cdp().send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    }, { timeoutMs, signal });
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description
        || result.exceptionDetails.text
        || 'the page script threw an error';
      throw new Error(`Page JavaScript failed: ${String(detail).slice(0, 1000)}`);
    }
    return result.result?.value;
  }

  async #pageInfo(signal) {
    const expression = `(${readPageInfo.toString()})()`;
    let lastError;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.#evaluateRaw(expression, { timeoutMs: 5000, signal });
      } catch (error) {
        lastError = error;
        if (signal?.aborted) throw abortError(signal);
        await delay(150, signal);
      }
    }
    throw lastError;
  }

  async #waitForReady(timeoutMs, signal) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      this.#throwIfAborted(signal);
      try {
        const state = await this.#evaluateRaw('document.readyState', { timeoutMs: 2000, signal });
        if (state === 'complete') return true;
      } catch {
        // The execution context is replaced during navigation; retry until the deadline.
      }
      await delay(150, signal);
    }
    return false;
  }

  async #navigate(url, { timeoutMs = DEFAULT_NAVIGATION_TIMEOUT_MS, signal } = {}) {
    const target = normalizeUrl(url);
    const limit = Math.max(1000, Math.min(Number(timeoutMs) || DEFAULT_NAVIGATION_TIMEOUT_MS, 60_000));
    const dialogBefore = this.dialogSeq;
    const load = this.#createEventWaiter('Page.loadEventFired', limit);
    let result;
    try {
      result = await this.#cdp().send('Page.navigate', { url: target }, { timeoutMs: limit + 3000, signal });
    } catch (error) {
      load.cancel();
      throw error;
    }
    if (result.errorText) {
      load.cancel();
      throw new Error(`Navigation to ${target} failed: ${result.errorText}`);
    }
    // A same-document navigation (for example a #hash change) has no new loader
    // and does not emit Page.loadEventFired.
    if (!result.loaderId) {
      load.cancel();
      await delay(100, signal);
    } else {
      try {
        await load.promise;
      } catch {
        if (signal?.aborted) throw abortError(signal);
      }
      await delay(120, signal);
    }
    const ready = await this.#waitForReady(Math.min(limit, 6000), signal);
    const page = await this.#pageInfo(signal);
    return {
      page,
      ...(ready ? {} : { warning: `The page did not finish loading within ${limit} ms; it may still be loading.` }),
      ...(this.dialogSeq !== dialogBefore ? { dialog: this.lastDialog } : {}),
    };
  }

  async #waitBrieflyForNavigationOrQuiet(quietMs, signal) {
    const load = this.#createEventWaiter('Page.loadEventFired', 2000);
    const outcome = await Promise.race([
      load.promise.then(() => 'load', () => 'timeout'),
      delay(quietMs, signal).then(() => 'quiet'),
    ]);
    if (outcome === 'quiet') {
      load.cancel();
      return { navigated: false };
    }
    await delay(120, signal);
    await this.#waitForReady(6000, signal);
    return { navigated: true };
  }

  // --------------------------------------------------------------- public API

  /** Launch Electron if needed and open a URL (about:blank when omitted). */
  async open(url, options = {}) {
    // Validate before launching so a bad URL never opens an unused window.
    const target = url === undefined || url === null || String(url).trim() === '' ? 'about:blank' : normalizeUrl(url);
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      const launched = await this.#ensureReady(options.signal);
      const result = await this.#navigate(target, options);
      return { ...result, launched };
    });
  }

  /** Navigate the current window, launching it first if necessary. */
  async goto(url, options = {}) {
    const target = normalizeUrl(url);
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      const launched = await this.#ensureReady(options.signal);
      const result = await this.#navigate(target, options);
      return { ...result, launched };
    });
  }

  async back(options = {}) {
    return this.#historyStep(-1, options);
  }

  async forward(options = {}) {
    return this.#historyStep(1, options);
  }

  async #historyStep(direction, options = {}) {
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      await this.#ensureReady(options.signal);
      const history = await this.#cdp().send('Page.getNavigationHistory', {}, { timeoutMs: 5000, signal: options.signal });
      const nextIndex = history.currentIndex + direction;
      if (nextIndex < 0 || nextIndex >= history.entries.length) {
        return { page: await this.#pageInfo(options.signal), changed: false };
      }
      const entry = history.entries[nextIndex];
      const limit = Math.max(1000, Math.min(Number(options.timeoutMs) || DEFAULT_NAVIGATION_TIMEOUT_MS, 60_000));
      const load = this.#createEventWaiter('Page.loadEventFired', limit);
      try {
        await this.#cdp().send('Page.navigateToHistoryEntry', { entryId: entry.id }, { timeoutMs: limit + 3000, signal: options.signal });
      } catch (error) {
        load.cancel();
        throw error;
      }
      try {
        await load.promise;
      } catch {
        if (options.signal?.aborted) throw abortError(options.signal);
      }
      await delay(120, options.signal);
      const ready = await this.#waitForReady(Math.min(limit, 6000), options.signal);
      return {
        page: await this.#pageInfo(options.signal),
        changed: true,
        ...(ready ? {} : { warning: 'The page did not finish loading; it may still be loading.' }),
      };
    });
  }

  async reload(options = {}) {
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      await this.#ensureReady(options.signal);
      const limit = Math.max(1000, Math.min(Number(options.timeoutMs) || DEFAULT_NAVIGATION_TIMEOUT_MS, 60_000));
      const load = this.#createEventWaiter('Page.loadEventFired', limit);
      try {
        await this.#cdp().send('Page.reload', {}, { timeoutMs: 5000, signal: options.signal });
      } catch (error) {
        load.cancel();
        throw error;
      }
      try {
        await load.promise;
      } catch {
        if (options.signal?.aborted) throw abortError(options.signal);
      }
      await delay(120, options.signal);
      const ready = await this.#waitForReady(Math.min(limit, 6000), options.signal);
      return {
        page: await this.#pageInfo(options.signal),
        ...(ready ? {} : { warning: 'The page did not finish reloading; it may still be loading.' }),
      };
    });
  }

  async snapshot(options = {}) {
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      await this.#ensureReady(options.signal);
      const limit = Math.max(1, Math.min(Number(options.limit) || 80, 200));
      const args = { limit, includeText: options.includeText !== false };
      const expression = `(${collectPageSnapshot.toString()})(${JSON.stringify(args)})`;
      const data = await this.#evaluateRaw(expression, { timeoutMs: 15_000, signal: options.signal });
      return { page: await this.#pageInfo(options.signal), ...data, limit };
    });
  }

  async getText(options = {}) {
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      await this.#ensureReady(options.signal);
      const args = { selector: options.selector || null, max: Number(options.max) || 8000 };
      const expression = `(${readText.toString()})(${JSON.stringify(args)})`;
      const data = await this.#evaluateRaw(expression, { timeoutMs: 10_000, signal: options.signal });
      if (data?.error === 'not_found') throw new Error(`No element matches selector "${options.selector}".`);
      return { page: await this.#pageInfo(options.signal), selector: args.selector, ...data };
    });
  }

  async click(options = {}) {
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      await this.#ensureReady(options.signal);
      const button = options.button || 'left';
      if (!VALID_BUTTONS.has(button)) throw new Error(`button must be left, right, or middle (got "${button}").`);
      const clickCount = Number(options.clickCount ?? 1);
      if (!Number.isInteger(clickCount) || clickCount < 1 || clickCount > 3) {
        throw new Error('click_count must be an integer from 1 to 3.');
      }
      const modifiers = modifierMask(options.modifiers);
      let x = options.x;
      let y = options.y;
      let clicked;
      if (options.selector) {
        const locate = await this.#evaluateRaw(
          `(${locateElementPoint.toString()})(${JSON.stringify(options.selector)})`,
          { timeoutMs: 10_000, signal: options.signal },
        );
        if (locate?.error === 'not_found') {
          throw new Error(`No element matches selector "${options.selector}". Use electron_browser snapshot to list selectors.`);
        }
        if (locate?.error === 'not_visible') {
          throw new Error(`Element "${options.selector}" has no visible box and cannot be clicked.`);
        }
        if (locate?.disabled) throw new Error(`Element "${options.selector}" is disabled and cannot be clicked.`);
        if (locate?.hit && !locate.hit.includesTarget) {
          throw new Error(
            `The click point for "${options.selector}" is covered by ${locate.hit.text || `<${locate.hit.tag}>`}. `
            + 'Dismiss the overlay, or take a screenshot and click by x/y coordinates.',
          );
        }
        x = locate.x;
        y = locate.y;
        clicked = { selector: options.selector, x, y, width: locate.width, height: locate.height, tag: locate.tag, text: locate.text };
      } else {
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw new Error('click requires either selector or both x and y viewport coordinates.');
        }
        clicked = { x, y };
      }
      const dialogBefore = this.dialogSeq;
      const bits = BUTTON_BITS[button];
      const send = (type, extra = {}) => this.#cdp().send('Input.dispatchMouseEvent', {
        type, x, y, button, modifiers, ...extra,
      }, { timeoutMs: 8000, signal: options.signal });
      await send('mouseMoved', { buttons: 0 });
      await send('mousePressed', { buttons: bits, clickCount: 1 });
      await send('mouseReleased', { buttons: 0, clickCount: 1 });
      for (let count = 2; count <= clickCount; count += 1) {
        await send('mousePressed', { buttons: bits, clickCount: count });
        await send('mouseReleased', { buttons: 0, clickCount: count });
      }
      const nav = await this.#waitBrieflyForNavigationOrQuiet(450, options.signal);
      return {
        page: await this.#pageInfo(options.signal),
        clicked,
        navigated: nav.navigated,
        ...(this.dialogSeq !== dialogBefore ? { dialog: this.lastDialog } : {}),
      };
    });
  }

  async hover(options = {}) {
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      await this.#ensureReady(options.signal);
      let x = options.x;
      let y = options.y;
      let hovered;
      if (options.selector) {
        const locate = await this.#evaluateRaw(
          `(${locateElementPoint.toString()})(${JSON.stringify(options.selector)})`,
          { timeoutMs: 10_000, signal: options.signal },
        );
        if (locate?.error === 'not_found') {
          throw new Error(`No element matches selector "${options.selector}". Use electron_browser snapshot to list selectors.`);
        }
        if (locate?.error === 'not_visible') {
          throw new Error(`Element "${options.selector}" has no visible box.`);
        }
        x = locate.x;
        y = locate.y;
        hovered = { selector: options.selector, x, y, tag: locate.tag, text: locate.text };
      } else {
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw new Error('hover requires either selector or both x and y viewport coordinates.');
        }
        hovered = { x, y };
      }
      await this.#cdp().send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x, y, button: 'none', buttons: 0,
      }, { timeoutMs: 8000, signal: options.signal });
      await delay(150, options.signal);
      return { page: await this.#pageInfo(options.signal), hovered };
    });
  }

  async fill(options = {}) {
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      await this.#ensureReady(options.signal);
      if (!options.selector) throw new Error('fill requires selector.');
      const text = options.text ?? '';
      const expression = `(${fillElement.toString()})(${JSON.stringify({ selector: options.selector, text: String(text) })})`;
      const data = await this.#evaluateRaw(expression, { timeoutMs: 10_000, signal: options.signal });
      if (data?.error === 'not_found') throw new Error(`No element matches selector "${options.selector}".`);
      if (data?.error === 'disabled') throw new Error(`Element "${options.selector}" is disabled.`);
      if (data?.error === 'readonly') throw new Error(`Element "${options.selector}" is read-only.`);
      if (data?.error === 'unsupported_input_type') throw new Error(`fill does not support <input type="${data.inputType}">. Use click for checkboxes/radios, or electron_browser type for special editors.`);
      if (data?.error === 'option_not_found') {
        const choices = (data.options || []).map((option) => `${JSON.stringify(option.value)} (${JSON.stringify(option.text)})`).join(', ');
        throw new Error(`No option matches "${text}" in "${options.selector}". Available options: ${choices || 'none'}.`);
      }
      if (data?.error === 'unsupported_element') throw new Error(`Element "${options.selector}" (${data.tag}) does not accept text input. Use click/type for custom widgets.`);
      await delay(120, options.signal);
      return { page: await this.#pageInfo(options.signal), filled: { selector: options.selector, ...data } };
    });
  }

  async typeText(options = {}) {
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      await this.#ensureReady(options.signal);
      const text = String(options.text ?? '');
      const dialogBefore = this.dialogSeq;
      // Use real keyDown/keyUp events per character. Input.insertText works in
      // ordinary inputs, but xterm.js terminals (e.g. Tencent Cloud Shell) only
      // consume keyboard events and silently ignore insertText.
      const cdp = this.#cdp();
      for (const ch of [...text]) {
        let key = null;
        try {
          key = parseKeyCombo(ch === ' ' ? 'Space'
            : (ch === '\n' || ch === '\r' ? 'Enter' : ch));
        } catch {
          key = null;
        }
        if (!key) {
          // Fallback for characters that are not single keyboard keys (CJK,
          // emoji, etc.). Most editors accept insertText for these.
          await cdp.send('Input.insertText', { text: ch }, {
            timeoutMs: 8000,
            signal: options.signal,
          });
          continue;
        }
        const base = {
          key: key.key,
          code: key.code,
          windowsVirtualKeyCode: key.windowsVirtualKeyCode,
          nativeVirtualKeyCode: key.nativeVirtualKeyCode,
          modifiers: key.modifiers,
        };
        await cdp.send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          ...base,
          text: key.text,
          unmodifiedText: key.unmodifiedText,
        }, { timeoutMs: 8000, signal: options.signal });
        await cdp.send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          ...base,
        }, { timeoutMs: 8000, signal: options.signal });
      }
      await delay(100, options.signal);
      return {
        page: await this.#pageInfo(options.signal),
        typedCharacters: [...text].length,
        ...(this.dialogSeq !== dialogBefore ? { dialog: this.lastDialog } : {}),
      };
    });
  }

  async press(options = {}) {
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      await this.#ensureReady(options.signal);
      const key = parseKeyCombo(options.key);
      const dialogBefore = this.dialogSeq;
      const base = {
        key: key.key,
        code: key.code,
        windowsVirtualKeyCode: key.windowsVirtualKeyCode,
        nativeVirtualKeyCode: key.nativeVirtualKeyCode,
        modifiers: key.modifiers,
      };
      const send = (type, extra = {}) => this.#cdp().send('Input.dispatchKeyEvent', { type, ...base, ...extra }, {
        timeoutMs: 8000,
        signal: options.signal,
      });
      const producesText = key.text !== undefined;
      await send(producesText ? 'keyDown' : 'rawKeyDown', producesText ? { text: key.text, unmodifiedText: key.unmodifiedText } : {});
      await send('keyUp');
      let navigated = false;
      if (key.key === 'Enter' || key.key === ' ') {
        const nav = await this.#waitBrieflyForNavigationOrQuiet(450, options.signal);
        navigated = nav.navigated;
      } else {
        await delay(120, options.signal);
      }
      return {
        page: await this.#pageInfo(options.signal),
        pressed: key.label,
        navigated,
        ...(this.dialogSeq !== dialogBefore ? { dialog: this.lastDialog } : {}),
      };
    });
  }

  async scroll(options = {}) {
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      await this.#ensureReady(options.signal);
      const direction = options.direction || 'down';
      if (!['up', 'down', 'left', 'right'].includes(direction)) {
        throw new Error('direction must be up, down, left, or right.');
      }
      const amount = options.amount === undefined ? 600 : Number(options.amount);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 20_000) {
        throw new Error('amount must be a positive number of pixels, at most 20000.');
      }
      const expression = `(${scrollPage.toString()})(${JSON.stringify({ direction, amount, selector: options.selector || null })})`;
      const data = await this.#evaluateRaw(expression, { timeoutMs: 10_000, signal: options.signal });
      if (data?.error === 'not_found') throw new Error(`No element matches selector "${options.selector}".`);
      if (data?.error) throw new Error(`Scroll failed: ${data.error}`);
      await delay(150, options.signal);
      return {
        page: await this.#pageInfo(options.signal),
        scrolled: options.selector ? { selector: options.selector, mode: 'element' } : { direction, amount, mode: 'window' },
      };
    });
  }

  async wait(options = {}) {
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      await this.#ensureReady(options.signal);
      const timeoutMs = Math.max(100, Math.min(Number(options.timeoutMs) || DEFAULT_ACTION_TIMEOUT_MS, 60_000));
      const started = Date.now();
      if (options.selector || options.text) {
        const selector = options.selector || null;
        const text = options.text === undefined ? null : String(options.text);
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          this.#throwIfAborted(options.signal);
          let matched = false;
          try {
            if (selector) {
              const expression = `(() => {
                const el = document.querySelector(${JSON.stringify(selector)});
                if (!el) return false;
                const rect = el.getBoundingClientRect();
                if (rect.width < 1 || rect.height < 1) return false;
                const style = getComputedStyle(el);
                if (style.display === 'none' || style.visibility === 'hidden') return false;
                return typeof el.checkVisibility !== 'function' || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
              })()`;
              matched = (await this.#evaluateRaw(expression, { timeoutMs: 3000, signal: options.signal })) === true;
            } else {
              const expression = `(() => document.body ? (document.body.innerText || '').includes(${JSON.stringify(text)}) : false)()`;
              matched = (await this.#evaluateRaw(expression, { timeoutMs: 3000, signal: options.signal })) === true;
            }
          } catch {
            // Navigation may replace the execution context mid-wait; retry.
          }
          if (matched) {
            const page = await this.#pageInfo(options.signal);
            return { page, condition: selector ? 'selector' : 'text', target: selector || text, waitedMs: Date.now() - started, matched: true };
          }
          await delay(180, options.signal);
        }
        throw new Error(`Timed out after ${timeoutMs} ms waiting for ${selector ? `selector "${selector}"` : `text ${JSON.stringify(text)}`}.`);
      }
      if (options.ms !== undefined) {
        const ms = Number(options.ms);
        if (!Number.isFinite(ms) || ms < 0 || ms > 30_000) throw new Error('ms must be between 0 and 30000.');
        await delay(ms, options.signal);
        return { page: await this.#pageInfo(options.signal), condition: 'delay', waitedMs: ms, matched: true };
      }
      throw new Error('wait requires one of: ms, selector, or text.');
    });
  }

  async evaluateScript(script, options = {}) {
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      await this.#ensureReady(options.signal);
      const expression = buildEvaluateExpression(script);
      const payload = await this.#evaluateRaw(expression, { timeoutMs: Number(options.timeoutMs) || 15_000, signal: options.signal });
      let result = null;
      let resultType = 'undefined';
      let truncated = false;
      if (payload && payload.kind === 'json') {
        result = payload.value;
        resultType = result === null ? 'null' : typeof result;
        const serialized = JSON.stringify(result);
        if (serialized !== undefined && serialized.length > MAX_EVAL_CHARS) {
          truncated = true;
          result = `${serialized.slice(0, MAX_EVAL_CHARS)}\n… [truncated; the full JSON value is ${serialized.length} characters]`;
          resultType = 'truncated-json';
        }
      }
      let page = null;
      try {
        page = await this.#pageInfo(options.signal);
      } catch {
        // The page may have navigated itself while the script ran; the result is still valid.
      }
      return { page, result, resultType, truncated };
    });
  }

  async screenshot(options = {}) {
    return this.enqueue(async () => {
      this.#throwIfAborted(options.signal);
      await this.#ensureReady(options.signal);
      await this.#waitForReady(3000, options.signal);
      const page = await this.#pageInfo(options.signal);
      const viewport = page.viewport;
      let clip;
      let mode = 'viewport';
      let target = null;
      let contentSize = null;

      if (options.selector) {
        mode = 'element';
        const rect = await this.#evaluateRaw(
          `(${readElementRect.toString()})(${JSON.stringify(options.selector)})`,
          { timeoutMs: 10_000, signal: options.signal },
        );
        if (rect?.error === 'not_found') throw new Error(`No element matches selector "${options.selector}".`);
        if (rect?.error === 'not_visible') throw new Error(`Element "${options.selector}" has no visible box to capture.`);
        target = { selector: options.selector, tag: rect.tag };
        clip = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        await delay(80, options.signal);
      } else if (options.fullPage) {
        mode = 'full_page';
        const metrics = await this.#cdp().send('Page.getLayoutMetrics', {}, { timeoutMs: 8000, signal: options.signal });
        const size = metrics.cssContentSize || metrics.contentSize || { width: viewport.width, height: viewport.height };
        contentSize = {
          width: Math.max(1, Math.ceil(size.width)),
          height: Math.max(1, Math.ceil(Math.max(size.height, viewport.height))),
        };
        clip = { x: 0, y: 0, width: contentSize.width, height: contentSize.height };
      } else {
        clip = { x: viewport.scrollX, y: viewport.scrollY, width: viewport.width, height: viewport.height };
      }

      const pixelCount = clip.width * clip.height;
      // CDP returns device pixels by default. Normalize output so one PNG pixel
      // equals one CSS pixel, keeping screenshot coordinates aligned with the
      // viewport coordinates accepted by click/hover.
      const devicePixelRatio = Number(viewport.devicePixelRatio) > 0 ? Number(viewport.devicePixelRatio) : 1;
      const cssScale = 1 / devicePixelRatio;
      let fitScale = 1;
      if (mode !== 'viewport') {
        const maxSide = Math.max(clip.width, clip.height);
        fitScale = Math.min(1, MAX_SCREENSHOT_SIDE / maxSide, Math.sqrt(MAX_SCREENSHOT_PIXELS / Math.max(1, pixelCount)));
        fitScale = Math.max(fitScale, 0.01);
      }
      const scale = cssScale * fitScale;
      clip = {
        x: Math.max(0, Math.round(clip.x * 100) / 100),
        y: Math.max(0, Math.round(clip.y * 100) / 100),
        width: Math.max(1, Math.round(clip.width * 100) / 100),
        height: Math.max(1, Math.round(clip.height * 100) / 100),
        scale,
      };

      let capture;
      let lastError;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          capture = await this.#cdp().send('Page.captureScreenshot', {
            format: 'png',
            fromSurface: true,
            captureBeyondViewport: mode !== 'viewport',
            clip,
          }, { timeoutMs: 20_000, signal: options.signal });
          break;
        } catch (error) {
          lastError = error;
          if (options.signal?.aborted) throw abortError(options.signal);
          await delay(200, options.signal);
        }
      }
      if (!capture) throw lastError || new Error('Electron did not return a screenshot.');
      const png = Buffer.from(capture.data, 'base64');
      const dimensions = readPngSize(png);
      const dir = path.resolve(this.screenshotDir);
      await fs.mkdir(dir, { recursive: true });
      const filePath = path.join(dir, createScreenshotFileName());
      await fs.writeFile(filePath, png);

      return {
        page,
        path: filePath,
        png,
        width: dimensions.width,
        height: dimensions.height,
        mode,
        fullPage: mode === 'full_page',
        target,
        contentSize,
        viewport,
        scale,
        fitScale,
        devicePixelRatio,
        capturedCssSize: { width: Math.round(clip.width), height: Math.round(clip.height) },
        scaled: fitScale < 1,
      };
    });
  }

  async status() {
    return this.enqueue(async () => {
      if (this.disposed) return { running: false };
      const running = Boolean(this.cdp && !this.cdp.closed && this.child && this.child.exitCode === null);
      if (!running) return { running: false };
      try {
        return { running: true, page: await this.#pageInfo(), ...(this.lastDialog ? { lastDialog: this.lastDialog } : {}) };
      } catch (error) {
        return { running: false, warning: error instanceof Error ? error.message : String(error) };
      }
    });
  }

  async close() {
    return this.enqueue(async () => {
      if (this.disposed) return { closed: true };
      await this.#closeInternal();
      return { closed: true };
    });
  }

  /** Tear down the window and any queued work. Called when the plugin unloads. */
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const closing = this.#closeInternal().catch(() => {});
    await Promise.race([this.queue.catch(() => {}), delay(2000).catch(() => {})]);
    await closing;
    await this.#cleanupProfile(this.profileDir);
  }
}
