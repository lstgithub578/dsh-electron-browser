import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserSession } from '../lib/browser-session.js';

const RUN_E2E = process.env.DSH_ELECTRON_BROWSER_E2E === '1'
  || process.env.npm_lifecycle_event === 'test:e2e';

const firstPage = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Electron E2E</title>
  <style>
    body { font-family: sans-serif; margin: 24px; }
    #result { font-weight: 700; }
    .tall { height: 1600px; background: linear-gradient(#eef, #ffe); }
  </style>
</head>
<body>
  <h1 id="heading">Electron E2E</h1>
  <p>Initial text.</p>
  <form id="form">
    <label for="name">Name</label>
    <input id="name" name="name" placeholder="Your name">
    <label for="color">Color</label>
    <select id="color">
      <option value="red">Red</option>
      <option value="blue">Blue</option>
      <option value="green">Green</option>
    </select>
    <button id="submit" type="submit">Save</button>
  </form>
  <p id="result">Nothing saved yet.</p>
  <button id="alertbtn" type="button" onclick="alert('hello from alert'); document.getElementById('alerted').textContent='alert done';">Alert me</button>
  <span id="alerted"></span>
  <button id="hoverbtn" type="button" onmouseover="this.dataset.hovered='yes'">Hover me</button>
  <button class="no-id" type="button" onclick="document.getElementById('noid-result').textContent='first no-id clicked'">First no-id</button>
  <button class="no-id" type="button" onclick="document.getElementById('noid-result').textContent='second no-id clicked'">Second no-id</button>
  <span id="noid-result"></span>
  <a id="blank" href="/second.html" target="_blank">Open second page in new tab</a>
  <label><input id="check" type="checkbox"> Accept terms</label>
  <textarea id="notes" placeholder="Notes"></textarea>
  <div id="editable" contenteditable="true">edit me</div>
  <div class="tall">Tall spacer</div>
  <button id="bottom" type="button" onclick="document.getElementById('bottom-result').textContent='bottom clicked'">Bottom action</button>
  <span id="bottom-result"></span>
  <script>
    document.getElementById('form').addEventListener('submit', (event) => {
      event.preventDefault();
      const name = document.getElementById('name').value;
      const color = document.getElementById('color').value;
      document.getElementById('result').textContent = name + ' likes ' + color;
    });
  </script>
</body>
</html>`;

const secondPage = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Second Page</title></head>
<body>
  <h1>Second page</h1>
  <p>Navigation worked.</p>
  <a id="back" href="/">Back to first</a>
</body>
</html>`;

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

test('Electron browser end-to-end', { skip: !RUN_E2E, timeout: 150_000 }, async (t) => {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(request.url === '/second.html' ? secondPage : firstPage);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}/`;
  const secondUrl = `${baseUrl}second.html`;

  // Keep test screenshots out of the user's real Downloads folder.
  const screenshotDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-electron-browser-e2e-'));
  const browser = new BrowserSession({ showWindow: false, logger: silentLogger, screenshotDir });
  const screenshotPaths = [];
  t.after(async () => {
    try {
      await browser.dispose();
    } finally {
      server.close();
      for (const screenshotPath of screenshotPaths) await fs.rm(screenshotPath, { force: true }).catch(() => {});
      await fs.rm(screenshotDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  // Invalid URLs are rejected before Electron is launched.
  await assert.rejects(() => browser.open('javascript:alert(1)'), /Unsupported URL scheme/);
  assert.equal(browser.child, null);

  // Initial launch, navigation, and snapshot.
  const opened = await browser.open(baseUrl);
  assert.equal(opened.launched, true);
  assert.equal(opened.page.url, baseUrl);
  assert.equal(opened.page.title, 'Electron E2E');
  assert.equal(opened.page.readyState, 'complete');

  const snapshot = await browser.snapshot({ limit: 40 });
  assert.equal(snapshot.page.title, 'Electron E2E');
  assert.ok(snapshot.elements.some((element) => element.selector === '#name'));
  assert.ok(snapshot.elements.some((element) => element.selector === '#submit'));
  assert.ok(snapshot.elements.some((element) => element.selector === '#bottom'));
  assert.ok(snapshot.elements.some((element) => element.name === 'First no-id'));
  assert.ok(snapshot.elements.some((element) => element.name === 'Second no-id'));
  assert.ok(snapshot.totalElements >= snapshot.elements.length);
  assert.match(snapshot.text, /Initial text\./);
  assert.ok(snapshot.headings.some((heading) => heading.level === 1 && heading.text === 'Electron E2E'));

  // Fill a text input and a select, then submit through a real click.
  const filledName = await browser.fill({ selector: '#name', text: 'Ada Lovelace' });
  assert.equal(filledName.filled.ok, true);
  assert.equal(filledName.filled.valueLength, 12);
  const filledColor = await browser.fill({ selector: '#color', text: 'Blue' });
  assert.equal(filledColor.filled.selectedValue, 'blue');
  const submitted = await browser.click({ selector: '#submit' });
  assert.equal(submitted.navigated, false);
  const result = await browser.getText({ selector: '#result' });
  assert.equal(result.text, 'Ada Lovelace likes blue');

  // A real Tab moves focus and a real Enter submits the focused form.
  await browser.click({ selector: '#name' });
  await browser.press({ key: 'Tab' });
  const focusedAfterTab = await browser.evaluateScript('document.activeElement && document.activeElement.id');
  assert.equal(focusedAfterTab.result, 'color');
  await browser.click({ selector: '#name' });
  await browser.press({ key: 'Enter' });
  await browser.wait({ text: 'Ada Lovelace likes blue', timeoutMs: 3000 });
  const afterEnter = await browser.getText({ selector: '#result' });
  assert.equal(afterEnter.text, 'Ada Lovelace likes blue');

  // JavaScript dialogs are auto-accepted and reported to the caller.
  const alertClick = await browser.click({ selector: '#alertbtn' });
  assert.equal(alertClick.dialog?.type, 'alert');
  assert.equal(alertClick.dialog?.message, 'hello from alert');
  const alertWait = await browser.wait({ text: 'alert done', timeoutMs: 2000 });
  assert.equal(alertWait.matched, true);

  // Typing at the focused element, selecting with a keyboard shortcut, and filling contenteditable elements.
  await browser.click({ selector: '#notes' });
  const typed = await browser.typeText({ text: 'typed via insertText' });
  assert.equal(typed.typedCharacters, 20);
  const readBack = await browser.evaluateScript('({ notes: document.querySelector("#notes").value, active: document.activeElement.id })');
  assert.equal(readBack.result.notes, 'typed via insertText');
  assert.equal(readBack.result.active, 'notes');
  await browser.fill({ selector: '#notes', text: 'replace me' });
  await browser.click({ selector: '#notes' });
  await browser.press({ key: 'Control+A' });
  await browser.typeText({ text: 'selected replacement' });
  assert.equal((await browser.evaluateScript('document.querySelector("#notes").value')).result, 'selected replacement');
  const editable = await browser.fill({ selector: '#editable', text: 'new content' });
  assert.equal(editable.filled.contenteditable, true);
  const editableText = await browser.evaluateScript('document.querySelector("#editable").textContent');
  assert.equal(editableText.result, 'new content');

  // Structural selectors generated for elements without IDs stay unique and clickable.
  const firstNoId = snapshot.elements.find((element) => element.name === 'First no-id');
  assert.ok(firstNoId.selector);
  await browser.click({ selector: firstNoId.selector });
  await browser.wait({ text: 'first no-id clicked', timeoutMs: 2000 });
  const noIdText = await browser.getText({ selector: '#noid-result' });
  assert.equal(noIdText.text, 'first no-id clicked');

  // Hover reaches the element's pointer handlers, and checkbox clicking toggles state.
  const hovered = await browser.hover({ selector: '#hoverbtn' });
  assert.equal(hovered.hovered.selector, '#hoverbtn');
  await browser.wait({ selector: '#hoverbtn[data-hovered="yes"]', timeoutMs: 2000 });
  await browser.click({ selector: '#check' });
  assert.equal((await browser.evaluateScript('document.querySelector("#check").checked')).result, true);

  // Off-screen elements are scrolled into view before clicking.
  const bottom = await browser.click({ selector: '#bottom' });
  assert.ok(bottom.clicked.y > 0);
  await browser.wait({ text: 'bottom clicked', timeoutMs: 2000 });
  const bottomText = await browser.getText({ selector: '#bottom-result' });
  assert.equal(bottomText.text, 'bottom clicked');
  const atBottom = await browser.evaluateScript('({ y: window.scrollY, height: document.documentElement.scrollHeight })');
  assert.ok(atBottom.result.y > 500);

  // Async evaluate results and metadata.
  const asyncEval = await browser.evaluateScript('new Promise((resolve) => setTimeout(() => resolve({ sum: 2 + 2, label: "async" }), 50))');
  assert.deepEqual(asyncEval.result, { sum: 4, label: 'async' });
  assert.equal(asyncEval.resultType, 'object');
  assert.equal(asyncEval.truncated, false);
  const undefinedEval = await browser.evaluateScript('void 0');
  assert.equal(undefinedEval.resultType, 'undefined');
  const statementEval = await browser.evaluateScript('const left = 6; const right = 7; return { product: left * right };');
  assert.deepEqual(statementEval.result, { product: 42 });
  const awaitedEval = await browser.evaluateScript('await Promise.resolve("awaited")');
  assert.equal(awaitedEval.result, 'awaited');
  await assert.rejects(() => browser.evaluateScript('throw new Error("boom")'), /Page JavaScript failed: Error: boom/);
  const evaluateAlert = await browser.evaluateScript('alert("hello from evaluate")');
  assert.equal(evaluateAlert.resultType, 'undefined');
  assert.equal(evaluateAlert.dialog?.type, 'alert');
  assert.equal(evaluateAlert.dialog?.message, 'hello from evaluate');

  // Viewport screenshots are 1:1 with CSS pixels, even on a scaled display.
  const viewportShot = await browser.screenshot();
  screenshotPaths.push(viewportShot.path);
  assert.equal(existsSync(viewportShot.path), true);
  assert.equal(viewportShot.mode, 'viewport');
  assert.equal(Math.abs(viewportShot.width - viewportShot.viewport.width) <= 2, true, `width ${viewportShot.width} vs ${viewportShot.viewport.width}`);
  assert.equal(Math.abs(viewportShot.height - viewportShot.viewport.height) <= 2, true, `height ${viewportShot.height} vs ${viewportShot.viewport.height}`);
  assert.equal(viewportShot.scaled, false);
  const signature = (await fs.readFile(viewportShot.path)).subarray(0, 8);
  assert.deepEqual([...signature], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  // Full-page and element screenshots are normalized to CSS-pixel dimensions.
  const fullShot = await browser.screenshot({ fullPage: true });
  screenshotPaths.push(fullShot.path);
  assert.equal(fullShot.mode, 'full_page');
  assert.equal(Math.abs(fullShot.width - fullShot.contentSize.width) <= 2, true, `full width ${fullShot.width} vs ${fullShot.contentSize.width}`);
  assert.equal(Math.abs(fullShot.height - fullShot.contentSize.height) <= 2, true, `full height ${fullShot.height} vs ${fullShot.contentSize.height}`);
  assert.ok(fullShot.height >= fullShot.viewport.height);
  const elementShot = await browser.screenshot({ selector: '#form' });
  screenshotPaths.push(elementShot.path);
  assert.equal(elementShot.mode, 'element');
  assert.equal(Math.abs(elementShot.width - elementShot.capturedCssSize.width) <= 2, true);
  assert.equal(Math.abs(elementShot.height - elementShot.capturedCssSize.height) <= 2, true);

  // Full-page and viewport scroll behavior.
  await browser.scroll({ direction: 'up', amount: 5000 });
  const scrolledTop = await browser.evaluateScript('window.scrollY');
  assert.equal(scrolledTop.result, 0);
  await browser.scroll({ selector: '#heading' });
  const headingInView = await browser.evaluateScript('document.querySelector("#heading").getBoundingClientRect().top >= 0');
  assert.equal(headingInView.result, true);

  // target=_blank is loaded in the same tracked window, so it can be inspected.
  await browser.click({ selector: '#blank' });
  await browser.wait({ text: 'Navigation worked.', timeoutMs: 5000 });
  const second = await browser.status();
  assert.equal(second.running, true);
  assert.equal(second.page.url, secondUrl);
  assert.equal(second.page.title, 'Second Page');

  // History controls.
  const back = await browser.back();
  assert.equal(back.changed, true);
  assert.equal(back.page.title, 'Electron E2E');
  const forward = await browser.forward();
  assert.equal(forward.changed, true);
  assert.equal(forward.page.title, 'Second Page');
  const reloaded = await browser.reload();
  assert.equal(reloaded.page.title, 'Second Page');
  assert.equal((await browser.back()).page.title, 'Electron E2E');

  // Click by viewport coordinates.
  const byCoords = await browser.evaluateScript('(() => { const r = document.querySelector("#alertbtn").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()');
  const coordinateClick = await browser.click({ x: byCoords.result.x, y: byCoords.result.y });
  assert.equal(coordinateClick.navigated, false);
  assert.equal((await browser.evaluateScript('document.querySelector("#alerted").textContent')).result, 'alert done');

  // Close, verify the stopped state, then lazily relaunch.
  const closed = await browser.close();
  assert.equal(closed.closed, true);
  const stopped = await browser.status();
  assert.equal(stopped.running, false);
  const reopened = await browser.goto(secondUrl);
  assert.equal(reopened.launched, true);
  assert.equal(reopened.page.title, 'Second Page');
  const reopenedSnapshot = await browser.snapshot({ limit: 10 });
  assert.ok(reopenedSnapshot.elements.some((element) => element.name === 'Back to first'));

  const errorUrl = await browser.evaluateScript('location.href');
  assert.equal(errorUrl.result, secondUrl);
  await assert.rejects(
    () => browser.goto('http://127.0.0.1:1/unreachable'),
    /Navigation to .* failed: net::ERR_/,
  );
  const recovered = await browser.goto(baseUrl);
  assert.equal(recovered.page.title, 'Electron E2E');
});
