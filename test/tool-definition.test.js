import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserTool, createScreenshotTool, resolvePluginOptions } from '../index.js';

const page = {
  url: 'https://example.test/',
  title: 'Example',
  readyState: 'complete',
  viewport: { width: 1266, height: 707, scrollX: 0, scrollY: 0, devicePixelRatio: 1.25 },
};

function screenshotResult(overrides = {}) {
  return {
    page,
    png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
    path: 'C:\\Users\\you\\Downloads\\shot.png',
    width: 1266,
    height: 707,
    mode: 'viewport',
    fullPage: false,
    target: null,
    contentSize: null,
    viewport: page.viewport,
    scale: 0.8,
    fitScale: 1,
    devicePixelRatio: 1.25,
    capturedCssSize: { width: 1266, height: 707 },
    scaled: false,
    ...overrides,
  };
}

function fakeBrowser(overrides = {}) {
  const calls = [];
  const record = (name, value) => {
    calls.push([name, value]);
    return value;
  };
  const browser = {
    open: async (url, options) => record('open', { url, options }) && { page, launched: true },
    goto: async (url, options) => record('goto', { url, options }) && { page, launched: false },
    back: async () => record('back', {}) && { page, changed: true },
    forward: async () => record('forward', {}) && { page, changed: false },
    reload: async () => record('reload', {}) && { page },
    snapshot: async (options) => record('snapshot', options) && {
      page,
      elements: [
        {
          selector: '#submit',
          tag: 'button',
          role: 'button',
          name: 'Save',
          inViewport: true,
          rect: { x: 20, y: 30, width: 80, height: 24 },
        },
        {
          selector: 'a[href]',
          tag: 'a',
          role: 'link',
          name: 'More <info>',
          href: 'https://example.test/more',
          inViewport: false,
          rect: { x: 0, y: 900, width: 40, height: 20 },
        },
      ],
      totalElements: 4,
      headings: [{ level: 1, text: 'Welcome' }],
      text: 'Hello page text',
      textTruncated: false,
      textLength: 15,
      limit: 2,
    },
    click: async (options) => record('click', options) && {
      page,
      clicked: { selector: options.selector, x: 60, y: 42, tag: 'button', text: '<button> "Save"' },
      navigated: false,
      dialog: { type: 'alert', message: 'Saved', defaultPrompt: '', url: page.url },
    },
    hover: async (options) => record('hover', options) && {
      page,
      hovered: { selector: options.selector, x: 60, y: 42, tag: 'button', text: '<button> "Save"' },
    },
    fill: async (options) => record('fill', options) && {
      page,
      filled: { selector: options.selector, ok: true, tag: 'input', inputType: 'text', isPassword: false, valueLength: options.text.length },
    },
    typeText: async (options) => record('typeText', options) && { page, typedCharacters: [...options.text].length },
    press: async (options) => record('press', options) && { page, pressed: options.key, navigated: false },
    scroll: async (options) => record('scroll', options) && {
      page,
      scrolled: { direction: options.direction || 'down', amount: options.amount || 600, mode: 'window' },
    },
    wait: async (options) => record('wait', options) && {
      page,
      condition: options.selector ? 'selector' : 'delay',
      target: options.selector,
      waitedMs: 25,
      matched: true,
    },
    evaluateScript: async (script, options) => record('evaluateScript', { script, options }) && {
      page,
      result: { ok: true, script },
      resultType: 'object',
      truncated: false,
    },
    getText: async (options) => record('getText', options) && {
      page,
      selector: options.selector ?? null,
      text: 'Hello page text',
      truncated: false,
      length: 15,
      tag: 'body',
    },
    screenshot: async (options) => record('screenshot', options) && screenshotResult({
      mode: options.selector ? 'element' : options.fullPage ? 'full_page' : 'viewport',
      target: options.selector ? { selector: options.selector, tag: 'form' } : null,
      contentSize: options.fullPage ? { width: 1266, height: 2400 } : null,
    }),
    status: async () => record('status', {}) && { running: true, page },
    close: async () => record('close', {}) && { closed: true },
  };
  return { browser: { ...browser, ...overrides }, calls };
}

function imageContext({ supportsImages = true, saveError = null } = {}) {
  const saved = [];
  const ctx = {
    get(service) {
      if (service === 'llm') {
        return {
          resolveModelInfo: async () => ({ inputModalities: supportsImages ? ['text', 'image'] : ['text'] }),
        };
      }
      if (service === 'attachments') {
        return {
          saveImage: async (input) => {
            if (saveError) throw saveError;
            saved.push(input);
            return {
              attachmentId: 'att-123',
              mediaType: 'image/png',
              bytes: 4,
              width: 1266,
              height: 707,
              name: 'shot.png',
              originalDimensions: { width: 1266, height: 707 },
            };
          },
        };
      }
      return undefined;
    },
  };
  const exec = {
    agent: {
      options: { provider: 'test-provider', model: 'test-model' },
      session: { requestHeader: () => ({ config: { provider: 'test-provider', model: 'test-model' } }) },
    },
  };
  return { ctx, exec, saved };
}

test('plugin config validates types and unknown keys instead of silently ignoring them', () => {
  assert.deepEqual(resolvePluginOptions(undefined), { showWindow: true });
  assert.deepEqual(resolvePluginOptions(null), { showWindow: true });
  assert.deepEqual(resolvePluginOptions({}), { showWindow: true });
  assert.deepEqual(resolvePluginOptions({
    electronPath: ' C:\\Electron\\electron.exe ',
    screenshotDir: ' C:\\shots ',
    showWindow: false,
  }), {
    showWindow: false,
    electronPath: 'C:\\Electron\\electron.exe',
    screenshotDir: 'C:\\shots',
  });
  assert.throws(() => resolvePluginOptions([]), /config must be an object/);
  assert.throws(() => resolvePluginOptions('x'), /config must be an object/);
  assert.throws(() => resolvePluginOptions({ showWindow: 'false' }), /showWindow must be true or false/);
  assert.throws(() => resolvePluginOptions({ electronPath: '' }), /electronPath must be a non-empty string/);
  assert.throws(() => resolvePluginOptions({ screenshotDir: 7 }), /screenshotDir must be a non-empty string/);
  assert.throws(() => resolvePluginOptions({ showwindow: false }), /unknown config key "showwindow"/);
});

test('browser tool declares stable schema and actions', () => {
  const { browser } = fakeBrowser();
  const tool = createBrowserTool(browser);
  assert.equal(tool.name, 'electron_browser');
  assert.equal(tool.host, 'independent');
  assert.equal(tool.isConcurrencySafe(), false);
  assert.equal(tool.parameters.additionalProperties, false);
  assert.deepEqual(tool.parameters.required, ['action']);
  for (const action of ['open', 'goto', 'back', 'forward', 'reload', 'snapshot', 'click', 'fill', 'type', 'press', 'hover', 'scroll', 'wait', 'evaluate', 'get_text', 'status', 'close']) {
    assert.equal(tool.parameters.properties.action.enum.includes(action), true, action);
  }
  assert.equal(tool.output.render({}, { message: 'hello' })[0].text, 'hello');
});

test('open and goto dispatch with timeout and return page identity', async () => {
  const { browser, calls } = fakeBrowser();
  const tool = createBrowserTool(browser);
  const opened = await tool.execute({ action: 'open', url: 'example.test', timeout_ms: 5000 }, {});
  assert.equal(calls[0][0], 'open');
  assert.equal(calls[0][1].url, 'example.test');
  assert.equal(calls[0][1].options.timeoutMs, 5000);
  assert.equal(opened.url, page.url);
  assert.equal(opened.title, page.title);
  assert.match(opened.message, /Launched the Electron window and opened/);
  assert.match(opened.message, /Viewport: 1266x707 CSS px/);
  assert.equal(opened.data.launched, true);

  const navigated = await tool.execute({ action: 'goto', url: 'https://example.test/next' }, {});
  assert.equal(calls[1][0], 'goto');
  assert.equal(calls[1][1].url, 'https://example.test/next');
  assert.match(navigated.message, /Navigated to https:\/\/example\.test\//);
  await assert.rejects(() => tool.execute({ action: 'goto' }, {}), /requires a non-empty "url"/);
});

test('snapshot renders selectors, headings, text, and a truncation note', async () => {
  const { browser, calls } = fakeBrowser();
  const tool = createBrowserTool(browser);
  const result = await tool.execute({ action: 'snapshot', limit: 2, include_text: true }, {});
  assert.equal(calls[0][0], 'snapshot');
  assert.equal(calls[0][1].limit, 2);
  assert.equal(calls[0][1].includeText, true);
  assert.match(result.message, /Interactive elements \(2 shown of 4; increase limit to see more\)/);
  assert.match(result.message, /button "Save" selector="#submit"/);
  assert.match(result.message, /href="https:\/\/example\.test\/more"/);
  assert.match(result.message, /\(off-screen\)/);
  assert.match(result.message, /Headings:\n- h1: Welcome/);
  assert.match(result.message, /Page text:\nHello page text/);
  assert.equal(result.data.totalElements, 4);
});

test('click, fill, type, press, hover, scroll, and wait map their parameters', async () => {
  const { browser, calls } = fakeBrowser();
  const tool = createBrowserTool(browser);

  const clicked = await tool.execute({ action: 'click', selector: '#submit', button: 'right', click_count: 2, modifiers: ['Shift'] }, {});
  assert.deepEqual(calls.at(-1)[1], { selector: '#submit', x: undefined, y: undefined, button: 'right', clickCount: 2, modifiers: ['Shift'], signal: undefined });
  assert.match(clicked.message, /Clicked "#submit" at \(60, 42\)/);
  assert.match(clicked.message, /JavaScript alert dialog was auto-accepted: "Saved"/);

  await tool.execute({ action: 'fill', selector: '#name', text: '' }, {});
  assert.deepEqual(calls.at(-1)[1], { selector: '#name', text: '', signal: undefined });

  await tool.execute({ action: 'type', text: 'hello' }, {});
  assert.equal(calls.at(-1)[0], 'typeText');
  assert.match((await tool.execute({ action: 'type', text: 'hello' }, {})).message, /Typed 5 character/);
  await assert.rejects(() => tool.execute({ action: 'type', text: '' }, {}), /requires a non-empty "text"/);

  await tool.execute({ action: 'press', key: 'Control+A' }, {});
  assert.deepEqual(calls.at(-1)[1], { key: 'Control+A', signal: undefined });

  await tool.execute({ action: 'hover', x: 10, y: 20 }, {});
  assert.equal(calls.at(-1)[1].x, 10);
  assert.equal(calls.at(-1)[1].selector, undefined);

  await tool.execute({ action: 'scroll', direction: 'up', amount: 300 }, {});
  assert.equal(calls.at(-1)[1].direction, 'up');
  assert.equal(calls.at(-1)[1].amount, 300);

  await tool.execute({ action: 'wait', selector: '.ready', timeout_ms: 1500 }, {});
  assert.equal(calls.at(-1)[1].selector, '.ready');
  assert.equal(calls.at(-1)[1].timeoutMs, 1500);
  await assert.rejects(() => tool.execute({ action: 'wait', text: '' }, {}), /must not be empty/);
});

test('evaluate, get_text, back, forward, reload, status, and close render useful output', async () => {
  const { browser } = fakeBrowser();
  const tool = createBrowserTool(browser);
  const evaluated = await tool.execute({ action: 'evaluate', script: 'document.title', timeout_ms: 4000 }, {});
  assert.match(evaluated.message, /JavaScript result \(object\)/);
  assert.match(evaluated.message, /"ok": true/);

  const text = await tool.execute({ action: 'get_text', selector: 'body' }, {});
  assert.match(text.message, /Text of "body":\nHello page text/);

  assert.match((await tool.execute({ action: 'back' }, {})).message, /Went back\./);
  assert.match((await tool.execute({ action: 'forward' }, {})).message, /Cannot go forward/);
  assert.match((await tool.execute({ action: 'reload' }, {})).message, /Reloaded the page/);
  assert.match((await tool.execute({ action: 'status' }, {})).message, /is running/);
  assert.match((await tool.execute({ action: 'close' }, {})).message, /Electron browser closed/);
  await assert.rejects(() => tool.execute({ action: 'unknown' }, {}), /Unknown electron_browser action/);
});

test('screenshot tool returns an image block the model can view', async () => {
  const { browser, calls } = fakeBrowser();
  const { ctx, exec, saved } = imageContext();
  const tool = createScreenshotTool(browser, ctx);
  assert.equal(tool.name, 'electron_browser_screenshot');

  const result = await tool.execute({}, exec);
  assert.equal(calls[0][0], 'screenshot');
  assert.equal(calls[0][1].fullPage, false);
  assert.equal(result.ok, true);
  assert.equal(result.image.attachmentId, 'att-123');
  assert.equal(result.image.width, 1266);
  assert.equal(result.image.height, 707);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].mediaType, 'image/png');
  assert.equal(tool.output.schema.additionalProperties, false);
  const blocks = tool.output.render({}, result);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].type, 'text');
  assert.equal(blocks[1].type, 'image');
  assert.equal(blocks[1].attachment.attachmentId, 'att-123');
  assert.equal('originalDimensions' in blocks[1].attachment, false);
  assert.match(result.message, /The screenshot image is included in this result for viewing\./);
  assert.match(result.message, /The PNG is 1:1 with CSS pixels/);
});

test('screenshot tool passes full_page/selector and explains scaling', async () => {
  const { browser, calls } = fakeBrowser({
    screenshot: async (options) => {
      calls.push(['screenshot', options]);
      return screenshotResult({
        mode: options.selector ? 'element' : 'full_page',
        fullPage: !options.selector,
        target: options.selector ? { selector: options.selector, tag: 'form' } : null,
        contentSize: options.selector ? null : { width: 1266, height: 30000 },
        width: 1266,
        height: 16000,
        fitScale: 0.53,
        scaled: true,
      });
    },
  });
  const { ctx, exec } = imageContext();
  const tool = createScreenshotTool(browser, ctx);
  const full = await tool.execute({ full_page: true }, exec);
  assert.equal(calls[0][1].fullPage, true);
  assert.equal(full.fullPage, true);
  assert.match(full.message, /additionally scaled by 0\.530/);
  const element = await tool.execute({ selector: '#form' }, exec);
  assert.equal(calls[1][1].selector, '#form');
  assert.equal(element.selector, '#form');
  assert.match(element.message, /Captured an element \(#form\) PNG screenshot/);
  assert.match(element.message, /Element <form> captured at 1266x707 CSS px\./);
});

test('evaluate results report a JavaScript dialog raised during the action', async () => {
  const { browser } = fakeBrowser({
    evaluateScript: async () => ({
      page,
      result: null,
      resultType: 'undefined',
      truncated: false,
      dialog: { type: 'alert', message: 'hello from evaluate', defaultPrompt: '', url: page.url },
    }),
  });
  const tool = createBrowserTool(browser);
  const result = await tool.execute({ action: 'evaluate', script: 'alert("hello from evaluate")' }, {});
  assert.match(result.message, /JavaScript result \(undefined\):\nundefined/);
  assert.match(result.message, /JavaScript alert dialog was auto-accepted: "hello from evaluate"/);
  assert.equal(result.data.dialog.type, 'alert');
});

test('screenshot tool omits the image when the route has no image input', async () => {
  const { browser } = fakeBrowser();
  const { ctx, exec, saved } = imageContext({ supportsImages: false });
  const tool = createScreenshotTool(browser, ctx);
  const result = await tool.execute({}, exec);
  assert.equal('image' in result, false);
  assert.equal(saved.length, 0);
  assert.match(result.message, /does not declare image input/);
  assert.equal(tool.output.render({}, result).length, 1);
});

test('screenshot tool still succeeds when attachment storage fails', async () => {
  const { browser } = fakeBrowser();
  const { ctx, exec } = imageContext({ saveError: new Error('storage offline') });
  const tool = createScreenshotTool(browser, ctx);
  const result = await tool.execute({}, exec);
  assert.equal('image' in result, false);
  assert.match(result.message, /could not be embedded for viewing \(storage offline\)/);
  assert.match(result.message, /Saved to C:\\Users\\you\\Downloads/);
});
