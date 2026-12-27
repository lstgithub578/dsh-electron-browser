/** Keyboard combo parsing for CDP Input.dispatchKeyEvent. */

const MODIFIER_BITS = {
  Alt: 1,
  Control: 2,
  Ctrl: 2,
  Meta: 4,
  Command: 4,
  Cmd: 4,
  Shift: 8,
};

const SPECIAL_KEYS = {
  enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', vk: 9 },
  escape: { key: 'Escape', code: 'Escape', vk: 27 },
  esc: { key: 'Escape', code: 'Escape', vk: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  delete: { key: 'Delete', code: 'Delete', vk: 46 },
  del: { key: 'Delete', code: 'Delete', vk: 46 },
  insert: { key: 'Insert', code: 'Insert', vk: 45 },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  home: { key: 'Home', code: 'Home', vk: 36 },
  end: { key: 'End', code: 'End', vk: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', vk: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  shift: { key: 'Shift', code: 'ShiftLeft', vk: 16 },
  control: { key: 'Control', code: 'ControlLeft', vk: 17 },
  ctrl: { key: 'Control', code: 'ControlLeft', vk: 17 },
  alt: { key: 'Alt', code: 'AltLeft', vk: 18 },
  meta: { key: 'Meta', code: 'MetaLeft', vk: 91 },
  command: { key: 'Meta', code: 'MetaLeft', vk: 91 },
  cmd: { key: 'Meta', code: 'MetaLeft', vk: 91 },
  capslock: { key: 'CapsLock', code: 'CapsLock', vk: 20 },
  contextmenu: { key: 'ContextMenu', code: 'ContextMenu', vk: 93 },
  f1: { key: 'F1', code: 'F1', vk: 112 },
  f2: { key: 'F2', code: 'F2', vk: 113 },
  f3: { key: 'F3', code: 'F3', vk: 114 },
  f4: { key: 'F4', code: 'F4', vk: 115 },
  f5: { key: 'F5', code: 'F5', vk: 116 },
  f6: { key: 'F6', code: 'F6', vk: 117 },
  f7: { key: 'F7', code: 'F7', vk: 118 },
  f8: { key: 'F8', code: 'F8', vk: 119 },
  f9: { key: 'F9', code: 'F9', vk: 120 },
  f10: { key: 'F10', code: 'F10', vk: 121 },
  f11: { key: 'F11', code: 'F11', vk: 122 },
  f12: { key: 'F12', code: 'F12', vk: 123 },
};

const SYMBOL_CODES = {
  ' ': ['Space', 32],
  '`': ['Backquote', 192],
  '~': ['Backquote', 192],
  '-': ['Minus', 189],
  _: ['Minus', 189],
  '=': ['Equal', 187],
  '+': ['Equal', 187],
  '[': ['BracketLeft', 219],
  '{': ['BracketLeft', 219],
  ']': ['BracketRight', 221],
  '}': ['BracketRight', 221],
  '\\': ['Backslash', 220],
  '|': ['Backslash', 220],
  ';': ['Semicolon', 186],
  ':': ['Semicolon', 186],
  "'": ['Quote', 222],
  '"': ['Quote', 222],
  ',': ['Comma', 188],
  '<': ['Comma', 188],
  '.': ['Period', 190],
  '>': ['Period', 190],
  '/': ['Slash', 191],
  '?': ['Slash', 191],
};

function modifierName(token) {
  return token[0].toUpperCase() + token.slice(1).toLowerCase();
}

/**
 * Turn modifier names into the CDP Input modifier bitmask.
 * @param {readonly string[] | undefined} modifiers
 */
export function modifierMask(modifiers) {
  let mask = 0;
  if (modifiers === undefined) return mask;
  if (!Array.isArray(modifiers)) throw new Error('modifiers must be an array of Alt, Control, Meta, and Shift.');
  for (const token of modifiers) {
    if (typeof token !== 'string') throw new Error('Each modifier must be a string.');
    const normalized = modifierName(token);
    if (!(normalized in MODIFIER_BITS)) {
      throw new Error(`Unknown modifier "${token}". Use Alt, Control, Meta, or Shift.`);
    }
    mask |= MODIFIER_BITS[normalized];
  }
  return mask;
}

/**
 * Parse a key combo such as "Enter", "Tab", "Control+A", "Shift+ArrowDown", or "a".
 * @param {string} combo
 */
export function parseKeyCombo(combo) {
  if (typeof combo !== 'string' || combo.trim() === '') {
    throw new Error('key must be a non-empty string such as Enter, Tab, Control+A, or ArrowDown.');
  }
  let input = combo.trim();
  // Support the literal plus key in combos like "Control++".
  let keyToken;
  let modifierTokens = [];
  if (input === '+') {
    keyToken = '+';
  } else {
    const parts = input.split('+');
    if (parts.length > 1 && parts[parts.length - 1] === '') {
      // "Control++" splits to ["Control", "", ""].
      if (parts.length >= 2 && parts[parts.length - 2] === '') {
        modifierTokens = parts.slice(0, -2);
        keyToken = '+';
      } else {
        throw new Error(`Invalid key combo "${combo}".`);
      }
    } else {
      keyToken = parts.pop();
      modifierTokens = parts;
    }
  }
  if (!keyToken) throw new Error(`Invalid key combo "${combo}".`);

  let modifiers = 0;
  for (const token of modifierTokens) {
    const normalized = modifierName(token);
    if (!(normalized in MODIFIER_BITS)) {
      throw new Error(`Unknown modifier "${token}" in "${combo}". Use Alt, Control, Meta, or Shift.`);
    }
    modifiers |= MODIFIER_BITS[normalized];
  }

  const lower = keyToken.toLowerCase();
  const special = SPECIAL_KEYS[lower] ?? (/^f([1-9]|1[0-2])$/.test(lower) ? SPECIAL_KEYS[lower] : undefined);
  if (special) {
    const hasCommandModifier = (modifiers & (1 | 2 | 4)) !== 0;
    const text = special.text && !hasCommandModifier ? special.text : undefined;
    return {
      key: special.key,
      code: special.code,
      windowsVirtualKeyCode: special.vk,
      nativeVirtualKeyCode: special.vk,
      modifiers,
      text,
      unmodifiedText: text,
      label: input,
    };
  }

  if ([...keyToken].length !== 1) {
    throw new Error(`Unknown key "${keyToken}". Use a single character or a name such as Enter, Tab, Escape, ArrowDown, PageDown, F5, or Backspace.`);
  }
  const char = keyToken;
  const upper = char.toUpperCase();
  const hasCommandModifier = (modifiers & (1 | 2 | 4)) !== 0;
  let code;
  let vk;
  if (/[a-z]/i.test(char)) {
    code = `Key${upper}`;
    vk = upper.charCodeAt(0);
  } else if (/[0-9]/.test(char)) {
    code = `Digit${char}`;
    vk = char.charCodeAt(0);
  } else if (char in SYMBOL_CODES) {
    [code, vk] = SYMBOL_CODES[char];
  } else {
    code = '';
    vk = 0;
  }
  const isLetter = /[a-z]/i.test(char);
  const key = isLetter && hasCommandModifier
    ? ((modifiers & 8) !== 0 ? upper : char.toLowerCase())
    : ((modifiers & 8) !== 0 ? upper : char);
  const text = hasCommandModifier ? undefined : key;
  return {
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    modifiers,
    text,
    unmodifiedText: text,
    label: input,
  };
}
