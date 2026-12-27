/**
 * Pure page-side functions. Each function is serialized with Function#toString
 * and evaluated inside the page, so it must stay self-contained and must not
 * reference any module-scope helper.
 */

/** Read the basic page facts and viewport geometry. */
export function readPageInfo() {
  return {
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    viewport: {
      width: Math.round(window.innerWidth),
      height: Math.round(window.innerHeight),
      scrollX: Math.round(window.scrollX),
      scrollY: Math.round(window.scrollY),
      devicePixelRatio: window.devicePixelRatio || 1,
    },
  };
}

/**
 * Collect a compact, text-first view of the page: visible interactive elements
 * with unique CSS selectors, headings, and visible page text.
 */
export function collectPageSnapshot(options) {
  const limit = Math.max(1, Math.min(Number(options.limit) || 80, 200));
  const includeText = options.includeText !== false;
  const maxText = Math.max(200, Math.min(Number(options.maxText) || 6000, 12000));
  const maxName = 120;
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const clip = (value, max) => {
    const text = clean(value);
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  };
  const describe = (el) => {
    if (!el) return '';
    const tag = el.localName || 'node';
    const text = clip(el.getAttribute?.('aria-label') || el.innerText || el.textContent || '', 80);
    return text ? `<${tag}> "${text}"` : `<${tag}>`;
  };
  const isVisible = (el) => {
    if (!(el instanceof Element)) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    if (Number.parseFloat(style.opacity || '1') === 0) return false;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const rect = el.getBoundingClientRect();
    return rect.width >= 1 && rect.height >= 1;
  };
  const accessibleName = (el) => {
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const text = labelledby
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.innerText || '')
        .filter(Boolean)
        .join(' ');
      if (clean(text)) return clip(text, maxName);
    }
    const ariaLabel = clean(el.getAttribute('aria-label'));
    if (ariaLabel) return clip(ariaLabel, maxName);
    if (el.labels && el.labels.length > 0) {
      const text = clean(Array.from(el.labels).map((label) => label.innerText).join(' '));
      if (text) return clip(text, maxName);
    }
    const name = clean(
      el.getAttribute('alt')
      || el.getAttribute('title')
      || el.getAttribute('placeholder')
      || (el instanceof HTMLInputElement && ['submit', 'button', 'reset'].includes(el.type) ? el.value : '')
      || el.innerText
      || el.textContent
      || '',
    );
    return clip(name, maxName);
  };
  const explicitRole = (el) => clean(el.getAttribute('role')).split(/\s+/)[0] || '';
  const implicitRole = (el) => {
    if (el instanceof HTMLAnchorElement) return el.hasAttribute('href') ? 'link' : 'generic';
    if (el instanceof HTMLButtonElement) return 'button';
    if (el instanceof HTMLInputElement) {
      if (['button', 'submit', 'reset', 'image'].includes(el.type)) return 'button';
      if (el.type === 'checkbox') return 'checkbox';
      if (el.type === 'radio') return 'radio';
      if (el.type === 'range') return 'slider';
      if (el.type === 'search') return 'searchbox';
      return 'textbox';
    }
    if (el instanceof HTMLTextAreaElement) return 'textbox';
    if (el instanceof HTMLSelectElement) return el.multiple ? 'listbox' : 'combobox';
    if (el.localName === 'summary') return 'button';
    if (el.isContentEditable) return 'textbox';
    return 'generic';
  };
  const selectorFor = (el) => {
    if (el.id) {
      const idSelector = `#${CSS.escape(el.id)}`;
      try {
        if (document.querySelectorAll(idSelector).length === 1) return idSelector;
      } catch {
        // Fall through to the structural selector.
      }
    }
    const parts = [];
    let node = el;
    while (node && node !== document.documentElement) {
      let part = node.localName || '*';
      if (node.id) part += `#${CSS.escape(node.id)}`;
      const parent = node.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((child) => child.localName === node.localName);
        if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      try {
        if (document.querySelectorAll(parts.join(' > ')).length === 1) break;
      } catch {
        // Keep climbing if an intermediate selector is invalid.
      }
      node = parent;
    }
    return parts.join(' > ');
  };

  const candidateSelector = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'select',
    'textarea',
    'summary',
    '[role="button"]',
    '[role="link"]',
    '[role="textbox"]',
    '[role="searchbox"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="combobox"]',
    '[role="listbox"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]',
    '[role="switch"]',
    '[role="slider"]',
    '[contenteditable="true"]',
    '[onclick]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(', ');

  const seen = new Set();
  const visible = [];
  for (const el of document.querySelectorAll(candidateSelector)) {
    if (seen.has(el)) continue;
    seen.add(el);
    if (!isVisible(el)) continue;
    // Skip the document shell and non-interactive tab stops used only as containers.
    if (el === document.body || el === document.documentElement) continue;
    visible.push(el);
  }

  const elements = [];
  for (const el of visible.slice(0, limit)) {
    const rect = el.getBoundingClientRect();
    const role = explicitRole(el) || implicitRole(el);
    const isFormControl = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
    const isPassword = el instanceof HTMLInputElement && el.type === 'password';
    const item = {
      selector: selectorFor(el),
      tag: el.localName,
      role,
      name: accessibleName(el),
      inViewport: rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth,
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    };
    const inputType = el instanceof HTMLInputElement ? el.type : '';
    if (inputType) item.inputType = inputType;
    if (isFormControl && !isPassword && !(el instanceof HTMLSelectElement)) {
      const value = String(el.value ?? '');
      if (value) item.value = clip(value, 120);
      if (el.placeholder) item.placeholder = clip(el.placeholder, 80);
    }
    if (el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)) item.checked = el.checked;
    if (el instanceof HTMLOptionElement) item.selected = el.selected;
    if (el instanceof HTMLSelectElement) {
      const selected = el.selectedOptions?.[0];
      item.value = clip(selected ? selected.textContent || selected.value : '', 120);
    }
    if (el instanceof HTMLAnchorElement && el.href) item.href = el.href.slice(0, 400);
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') item.disabled = true;
    elements.push(item);
  }

  const headings = [];
  for (const el of document.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    if (headings.length >= 24 || !isVisible(el)) continue;
    const text = clip(el.innerText || el.textContent, 160);
    if (text) headings.push({ level: Number(el.localName.slice(1)), text });
  }

  let text = '';
  let textTruncated = false;
  let textLength = 0;
  if (includeText) {
    const raw = cleanLines(document.body?.innerText || '');
    textLength = raw.length;
    text = raw.length > maxText ? `${raw.slice(0, maxText)}\n… [page text truncated]` : raw;
    textTruncated = raw.length > maxText;
  }

  return {
    elements,
    totalElements: visible.length,
    headings,
    text,
    textTruncated,
    textLength,
  };

  function cleanLines(value) {
    return String(value || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
}

/**
 * Scroll a selector into view and resolve its click/hover point in viewport
 * coordinates. The result also reports what is painted on top at that point.
 */
export function locateElementPoint(selector) {
  const el = document.querySelector(selector);
  if (!el) return { error: 'not_found' };
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' });
  const rect = el.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) {
    return { error: 'not_visible', tag: el.localName };
  }
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const style = getComputedStyle(el);
  const top = document.elementFromPoint(x, y);
  const describe = (node) => {
    if (!node) return '';
    const text = String(node.getAttribute?.('aria-label') || node.innerText || node.textContent || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    return text ? `<${node.localName}> "${text}"` : `<${node.localName}>`;
  };
  return {
    x: Math.round(x * 100) / 100,
    y: Math.round(y * 100) / 100,
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    tag: el.localName,
    text: describe(el),
    disabled: Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true',
    pointerEvents: style.pointerEvents,
    hit: top
      ? {
        tag: top.localName,
        text: describe(top),
        includesTarget: top === el || el.contains(top) || top.contains(el),
      }
      : null,
  };
}

/** Set the value of a text-like input, textarea, select, or contenteditable. */
export function fillElement(input) {
  const el = document.querySelector(input.selector);
  if (!el) return { error: 'not_found' };
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const clip = (value, max) => {
    const text = clean(value);
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  };
  if (el.disabled) return { error: 'disabled', tag: el.localName };
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    if (el.readOnly) return { error: 'readonly', tag: el.localName };
    if (el instanceof HTMLInputElement) {
      const unsupported = ['file', 'checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'hidden', 'range', 'color'];
      if (unsupported.includes(el.type)) {
        return { error: 'unsupported_input_type', inputType: el.type, tag: 'input' };
      }
    }
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' });
    el.focus();
    const prototype = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    if (setter) setter.call(el, input.text);
    else el.value = input.text;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: input.text }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      ok: true,
      tag: el.localName,
      inputType: el instanceof HTMLInputElement ? el.type : 'textarea',
      isPassword: el instanceof HTMLInputElement && el.type === 'password',
      valueLength: input.text.length,
    };
  }
  if (el instanceof HTMLSelectElement) {
    if (el.disabled) return { error: 'disabled', tag: 'select' };
    const options = Array.from(el.options);
    const wanted = String(input.text);
    let index = options.findIndex((option) => option.value === wanted);
    if (index < 0) index = options.findIndex((option) => clean(option.textContent) === clean(wanted));
    if (index < 0) index = options.findIndex((option) => clean(option.textContent).toLowerCase() === clean(wanted).toLowerCase());
    if (index < 0) index = options.findIndex((option) => clean(option.textContent).includes(wanted));
    if (index < 0) {
      return {
        error: 'option_not_found',
        options: options.slice(0, 20).map((option) => ({ value: option.value, text: clip(option.textContent, 80) })),
      };
    }
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' });
    el.selectedIndex = index;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      ok: true,
      tag: 'select',
      selectedValue: el.value,
      selectedText: clip(el.options[index]?.textContent, 120),
    };
  }
  if (el.isContentEditable) {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' });
    el.focus();
    el.textContent = input.text;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: input.text }));
    return { ok: true, tag: el.localName, contenteditable: true, valueLength: input.text.length };
  }
  return { error: 'unsupported_element', tag: el.localName, role: el.getAttribute('role') || '' };
}

/** Read visible text from the whole page or one selector. */
export function readText(options) {
  const selector = options.selector;
  const el = selector ? document.querySelector(selector) : document.body;
  if (!el) return { error: 'not_found' };
  const raw = String(el.innerText || el.textContent || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const max = Math.max(200, Math.min(Number(options.max) || 8000, 12000));
  const truncated = raw.length > max;
  return {
    text: truncated ? `${raw.slice(0, max)}\n… [text truncated]` : raw,
    truncated,
    length: raw.length,
    tag: el.localName,
  };
}

/** Scroll the window or bring a selector into view. */
export function scrollPage(options) {
  if (options.selector) {
    const el = document.querySelector(options.selector);
    if (!el) return { error: 'not_found' };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' });
    return { ok: true, mode: 'selector' };
  }
  const amount = Number(options.amount) || 600;
  const direction = options.direction || 'down';
  let dx = 0;
  let dy = 0;
  if (direction === 'down') dy = amount;
  else if (direction === 'up') dy = -amount;
  else if (direction === 'right') dx = amount;
  else if (direction === 'left') dx = -amount;
  else return { error: 'invalid_direction', direction };
  window.scrollBy({ left: dx, top: dy, behavior: 'auto' });
  return { ok: true, mode: 'window', dx, dy };
}

/** Resolve an element's page-coordinate rectangle for a clipped screenshot. */
export function readElementRect(selector) {
  const el = document.querySelector(selector);
  if (!el) return { error: 'not_found' };
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' });
  const rect = el.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return { error: 'not_visible', tag: el.localName };
  return {
    x: rect.left + window.scrollX,
    y: rect.top + window.scrollY,
    width: rect.width,
    height: rect.height,
    tag: el.localName,
  };
}
