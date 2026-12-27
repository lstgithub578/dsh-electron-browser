import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeUrl } from '../lib/url.js';
import { modifierMask, parseKeyCombo } from '../lib/keys.js';
import {
  BrowserSession,
  buildEvaluateExpression,
  resolveElectronExecutable,
} from '../lib/browser-session.js';
import { parseWindowsDownloadsFolder, resolveDownloadsDirectory } from '../lib/downloads-dir.js';
import * as pageScripts from '../lib/page-scripts.js';

test('normalizeUrl adds schemes and keeps supported URLs', () => {
  assert.equal(normalizeUrl('example.com'), 'https://example.com/');
  assert.equal(normalizeUrl('example.com/docs?q=1'), 'https://example.com/docs?q=1');
  assert.equal(normalizeUrl('localhost:3000/app'), 'http://localhost:3000/app');
  assert.equal(normalizeUrl('127.0.0.1:8080'), 'http://127.0.0.1:8080/');
  assert.equal(normalizeUrl('example.com:8443/path'), 'https://example.com:8443/path');
  assert.equal(normalizeUrl('https://example.com/a'), 'https://example.com/a');
  assert.equal(normalizeUrl('about:blank'), 'about:blank');
  assert.equal(normalizeUrl('file:///C:/tmp/page.html'), 'file:///C:/tmp/page.html');
  assert.equal(normalizeUrl('data:text/html,<h1>Hi</h1>'), 'data:text/html,<h1>Hi</h1>');
});

test('normalizeUrl rejects unsupported schemes and empty input', () => {
  assert.throws(() => normalizeUrl('javascript:alert(1)'), /Unsupported URL scheme/);
  assert.throws(() => normalizeUrl('ftp://example.com/file'), /Unsupported URL scheme/);
  assert.throws(() => normalizeUrl('   '), /must not be empty/);
  assert.throws(() => normalizeUrl('mailto:test@example.com'), /Unsupported URL scheme/);
  assert.throws(() => normalizeUrl(42), /must be a string/);
});

test('parseKeyCombo understands named keys, characters, and modifier combos', () => {
  const enter = parseKeyCombo('Enter');
  assert.equal(enter.key, 'Enter');
  assert.equal(enter.code, 'Enter');
  assert.equal(enter.windowsVirtualKeyCode, 13);
  assert.equal(enter.text, '\r');
  assert.equal(enter.modifiers, 0);

  const ctrlA = parseKeyCombo('Control+A');
  assert.equal(ctrlA.key, 'a');
  assert.equal(ctrlA.code, 'KeyA');
  assert.equal(ctrlA.windowsVirtualKeyCode, 65);
  assert.equal(ctrlA.modifiers, 2);
  assert.equal(ctrlA.text, undefined);

  const shiftTab = parseKeyCombo('Shift+Tab');
  assert.equal(shiftTab.key, 'Tab');
  assert.equal(shiftTab.code, 'Tab');
  assert.equal(shiftTab.modifiers, 8);
  assert.equal(shiftTab.text, undefined);

  assert.equal(parseKeyCombo('a').text, 'a');
  assert.equal(parseKeyCombo('A').text, 'A');
  assert.equal(parseKeyCombo('Shift+a').key, 'A');
  assert.equal(parseKeyCombo('Shift+a').text, 'A');
  assert.equal(parseKeyCombo('Space').key, ' ');
  assert.equal(parseKeyCombo('Space').text, ' ');
  assert.equal(parseKeyCombo('PageDown').code, 'PageDown');
  assert.equal(parseKeyCombo('F5').windowsVirtualKeyCode, 116);
  assert.equal(parseKeyCombo('Control++').key, '+');
  assert.equal(parseKeyCombo('Control++').modifiers, 2);
});

test('parseKeyCombo rejects malformed combos', () => {
  assert.throws(() => parseKeyCombo(''), /non-empty/);
  assert.throws(() => parseKeyCombo('Hyper+A'), /Unknown modifier/);
  assert.throws(() => parseKeyCombo('NotAKey'), /Unknown key/);
  assert.throws(() => parseKeyCombo('Control+'), /Invalid key combo/);
});

test('modifierMask maps names to CDP bits', () => {
  assert.equal(modifierMask(undefined), 0);
  assert.equal(modifierMask([]), 0);
  assert.equal(modifierMask(['Alt', 'Shift']), 9);
  assert.equal(modifierMask(['Control', 'Meta']), 6);
  assert.throws(() => modifierMask(['Super']), /Unknown modifier/);
  assert.throws(() => modifierMask('Control'), /must be an array/);
});

test('buildEvaluateExpression wraps expressions and tolerates a trailing semicolon', () => {
  const wrapped = buildEvaluateExpression('document.title;');
  assert.match(wrapped, /__dshValue = await/);
  assert.match(wrapped, /document\.title\n/);
  assert.doesNotThrow(() => new Function(`return ${wrapped}`));
  assert.throws(() => buildEvaluateExpression('   '), /must not be empty/);
  assert.match(buildEvaluateExpression('({ a: 1 })'), /\(\{ a: 1 \}\)/);
});

test('buildEvaluateExpression accepts expression, statement, and top-level await forms', () => {
  const expression = buildEvaluateExpression('document.title');
  assert.match(expression, /return await \(\n document\.title|return await \(\ndocument\.title/);
  const statement = buildEvaluateExpression('const a = 2; return { a };');
  assert.match(statement, /const a = 2; return \{ a \};/);
  assert.doesNotThrow(() => new Function(`return ${statement}`));
  const awaiting = buildEvaluateExpression('await Promise.resolve(7)');
  assert.match(awaiting, /return await \(\nawait Promise\.resolve\(7\)/);
  const throwing = buildEvaluateExpression('throw new Error("boom")');
  assert.match(throwing, /throw new Error\("boom"\)/);
  assert.doesNotThrow(() => new Function(`return ${throwing}`));
});

test('page-side functions are self-contained parseable functions', () => {
  const expected = [
    'readPageInfo',
    'collectPageSnapshot',
    'locateElementPoint',
    'fillElement',
    'readText',
    'scrollPage',
    'readElementRect',
  ];
  for (const name of expected) {
    assert.equal(typeof pageScripts[name], 'function', `${name} export`);
    assert.doesNotThrow(() => new Function(`return (${pageScripts[name].toString()})`), `${name} parses`);
  }
});

test('resolveDownloadsDirectory honors the Windows known folder and platform defaults', () => {
  const registry = [
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders',
    '    {374DE290-123F-4565-9164-39C4925E467B}    REG_EXPAND_SZ    %USERPROFILE%\\Downloads',
  ].join('\r\n');
  assert.equal(parseWindowsDownloadsFolder(registry, { USERPROFILE: 'C:\\Users\\Ada' }), 'C:\\Users\\Ada\\Downloads');
  assert.equal(
    resolveDownloadsDirectory({ platform: 'win32', env: { USERPROFILE: 'C:\\Users\\Ada' }, registryOutput: registry }),
    'C:\\Users\\Ada\\Downloads',
  );
  assert.equal(
    resolveDownloadsDirectory({ platform: 'win32', env: { USERPROFILE: 'C:\\Users\\Ada' }, registryOutput: '' }),
    'C:\\Users\\Ada\\Downloads',
  );
  assert.equal(resolveDownloadsDirectory({ platform: 'darwin', home: '/Users/ada', env: {} }), '/Users/ada/Downloads');
  assert.equal(
    resolveDownloadsDirectory({ platform: 'linux', home: '/home/ada', env: {}, xdgDownloadDir: '/data/Downloads' }),
    '/data/Downloads',
  );
  assert.equal(
    resolveDownloadsDirectory({ platform: 'linux', home: '/home/ada', env: {}, xdgDownloadDir: '' }),
    '/home/ada/Downloads',
  );
});

test('resolveDownloadsDirectory reads XDG user-dirs.dirs on Linux', async () => {
  const configHome = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-downloads-test-'));
  try {
    await fs.writeFile(path.join(configHome, 'user-dirs.dirs'), 'XDG_DOWNLOAD_DIR="$HOME/My Downloads"\n', 'utf8');
    assert.equal(
      resolveDownloadsDirectory({ platform: 'linux', home: '/home/ada', env: { XDG_CONFIG_HOME: configHome } }),
      '/home/ada/My Downloads',
    );
  } finally {
    await fs.rm(configHome, { recursive: true, force: true });
  }
});

test('BrowserSession defaults screenshots to Downloads without launching Electron', () => {
  const browser = new BrowserSession();
  assert.equal(typeof browser.open, 'function');
  assert.equal(typeof browser.screenshot, 'function');
  assert.equal(browser.child, null);
  assert.equal(browser.cdp, null);
  assert.equal(browser.screenshotDir, resolveDownloadsDirectory());
  assert.equal(new BrowserSession({ screenshotDir: 'D:\\shots' }).screenshotDir, 'D:\\shots');
});

test('resolveElectronExecutable returns the installed executable when available', () => {
  let resolved;
  try {
    resolved = resolveElectronExecutable();
  } catch (error) {
    // A fresh checkout that has not downloaded the Electron binary yet.
    assert.match(error.message, /Electron runtime is not available/);
    return;
  }
  assert.equal(existsSync(resolved), true);
  assert.match(resolved, /electron(\.exe)?$/i);
});
