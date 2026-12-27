/** Human- and model-readable text formatting for tool results. */

export function formatPageBlock(page) {
  if (!page) return '';
  const viewport = page.viewport || {};
  const lines = [
    `URL: ${page.url || '(none)'}`,
    `Title: ${page.title || '(untitled)'}`,
    `Viewport: ${viewport.width ?? '?'}x${viewport.height ?? '?'} CSS px | scroll (${viewport.scrollX ?? 0}, ${viewport.scrollY ?? 0}) | readyState: ${page.readyState ?? 'unknown'}`,
  ];
  return lines.join('\n');
}

function formatDialog(dialog) {
  if (!dialog) return '';
  return `\nJavaScript ${dialog.type} dialog was auto-accepted: ${JSON.stringify(dialog.message || '')}.`;
}

function formatWarning(result) {
  return result?.warning ? `\nWarning: ${result.warning}` : '';
}

function formatElement(element, index) {
  const parts = [`${index + 1}. ${element.role || element.tag || 'element'}`];
  if (element.name) parts.push(JSON.stringify(element.name));
  parts.push(`selector=${JSON.stringify(element.selector)}`);
  if (element.disabled) parts.push('[disabled]');
  if (element.inputType) parts.push(`type=${element.inputType}`);
  if (element.checked !== undefined) parts.push(`checked=${element.checked}`);
  if (element.value !== undefined && element.value !== '') parts.push(`value=${JSON.stringify(element.value)}`);
  if (element.href) parts.push(`href=${JSON.stringify(element.href)}`);
  if (element.inViewport === false) parts.push('(off-screen)');
  return parts.join(' ');
}

/**
 * Format the action result. Chrome dialogs raised during an action are
 * appended for every action that does not already mention them itself.
 */
export function formatActionMessage(action, result) {
  const message = formatActionMessageInner(action, result);
  const alreadyMentionsDialog = ['open', 'goto', 'click', 'type', 'press', 'status'].includes(action);
  if (!alreadyMentionsDialog && result?.dialog) return `${message}${formatDialog(result.dialog)}`;
  return message;
}

function formatActionMessageInner(action, result) {
  switch (action) {
    case 'open': {
      const prefix = result.launched ? 'Launched the Electron window and opened' : 'Opened';
      return `${prefix} ${result.page?.url || 'about:blank'}.\n${formatPageBlock(result.page)}${formatWarning(result)}${formatDialog(result.dialog)}`;
    }
    case 'goto':
      return `Navigated to ${result.page?.url}.\n${formatPageBlock(result.page)}${formatWarning(result)}${formatDialog(result.dialog)}`;
    case 'back':
    case 'forward': {
      const verb = action === 'back' ? 'back' : 'forward';
      if (result.changed === false) {
        return `Cannot go ${verb}: already at the edge of this tab's navigation history.\n${formatPageBlock(result.page)}`;
      }
      return `Went ${verb}.\n${formatPageBlock(result.page)}${formatWarning(result)}`;
    }
    case 'reload':
      return `Reloaded the page.\n${formatPageBlock(result.page)}${formatWarning(result)}`;
    case 'close':
      return 'Electron browser closed.';
    case 'status': {
      if (!result.running) {
        return `Electron browser is not running.${result.warning ? ` ${result.warning}` : ' The next browser action launches it.'}`;
      }
      return `Electron browser is running.\n${formatPageBlock(result.page)}${formatDialog(result.lastDialog)}`;
    }
    case 'snapshot': {
      const elements = Array.isArray(result.elements) ? result.elements : [];
      const lines = [`Page snapshot.\n${formatPageBlock(result.page)}`];
      if (result.totalElements > elements.length) {
        lines.push(`Interactive elements (${elements.length} shown of ${result.totalElements}; increase limit to see more):`);
      } else {
        lines.push(`Interactive elements (${elements.length}):`);
      }
      if (elements.length === 0) lines.push('(none found)');
      else for (let index = 0; index < elements.length; index += 1) lines.push(formatElement(elements[index], index));
      if (Array.isArray(result.headings) && result.headings.length > 0) {
        lines.push('', 'Headings:');
        for (const heading of result.headings) lines.push(`- h${heading.level}: ${heading.text}`);
      }
      if (result.text !== undefined) {
        lines.push('', 'Page text:');
        lines.push(result.text || '(no visible text)');
      }
      return lines.join('\n');
    }
    case 'click': {
      const c = result.clicked || {};
      const target = c.selector
        ? `${JSON.stringify(c.selector)} at (${c.x}, ${c.y})`
        : `(${c.x}, ${c.y})`;
      return `Clicked ${target}.${result.navigated ? ' The page started navigating.' : ''}\n${formatPageBlock(result.page)}${formatWarning(result)}${formatDialog(result.dialog)}`;
    }
    case 'hover': {
      const h = result.hovered || {};
      return `Hovered ${h.selector ? JSON.stringify(h.selector) : `(${h.x}, ${h.y})`}.\n${formatPageBlock(result.page)}`;
    }
    case 'fill': {
      const filled = result.filled || {};
      let detail;
      if (filled.tag === 'select') {
        detail = `Selected ${JSON.stringify(filled.selectedText || '')} (value ${JSON.stringify(filled.selectedValue || '')})`;
      } else {
        detail = `Filled ${JSON.stringify(result.filled?.selector || '')} with ${filled.valueLength ?? 0} character(s)${filled.isPassword ? ' (password value hidden)' : ''}`;
      }
      return `${detail}.\n${formatPageBlock(result.page)}`;
    }
    case 'type':
      return `Typed ${result.typedCharacters ?? 0} character(s) at the focused element.\n${formatPageBlock(result.page)}${formatDialog(result.dialog)}`;
    case 'press':
      return `Pressed ${result.pressed}.${result.navigated ? ' The page started navigating.' : ''}\n${formatPageBlock(result.page)}${formatWarning(result)}${formatDialog(result.dialog)}`;
    case 'scroll': {
      const s = result.scrolled || {};
      const how = s.mode === 'element'
        ? `Brought ${JSON.stringify(s.selector)} into view`
        : `Scrolled ${s.direction} by ${s.amount} px`;
      return `${how}.\n${formatPageBlock(result.page)}`;
    }
    case 'wait': {
      const what = result.condition === 'delay'
        ? `Waited ${result.waitedMs} ms`
        : result.condition === 'selector'
          ? `Selector ${JSON.stringify(result.target)} appeared after ${result.waitedMs} ms`
          : `Text ${JSON.stringify(result.target)} appeared after ${result.waitedMs} ms`;
      return `${what}.\n${formatPageBlock(result.page)}`;
    }
    case 'evaluate': {
      let printed;
      if (result.resultType === 'undefined') printed = 'undefined';
      else if (result.resultType === 'truncated-json') printed = result.result;
      else if (typeof result.result === 'string') printed = result.result;
      else printed = JSON.stringify(result.result, null, 2);
      return `JavaScript result (${result.resultType}):\n${printed}${result.page ? `\n${formatPageBlock(result.page)}` : ''}`;
    }
    case 'get_text': {
      const label = result.selector ? `Text of ${JSON.stringify(result.selector)}` : 'Visible page text';
      const note = result.truncated ? ` (truncated from ${result.length} characters)` : '';
      return `${label}${note}:\n${result.text || '(no visible text)'}\n${formatPageBlock(result.page)}`;
    }
    default:
      return formatPageBlock(result.page);
  }
}

export function formatScreenshotMessage(result) {
  const description = result.mode === 'full_page'
    ? 'a full-page PNG screenshot'
    : result.mode === 'element'
      ? `an element (${result.target?.selector || result.target?.tag || 'unknown'}) PNG screenshot`
      : 'a viewport PNG screenshot';
  const lines = [`Captured ${description} (${result.width}x${result.height} px).`, `Saved to ${result.path}.`];
  if (result.mode === 'viewport') {
    lines.push(`Viewport: ${result.viewport.width}x${result.viewport.height} CSS px at scroll (${result.viewport.scrollX}, ${result.viewport.scrollY}).`);
    const aligned = Math.abs(result.width - result.viewport.width) <= 2 && Math.abs(result.height - result.viewport.height) <= 2;
    if (aligned) {
      lines.push('The PNG is 1:1 with CSS pixels; click x/y coordinates use the same coordinate space as this image.');
    } else {
      lines.push(`The PNG (${result.width}x${result.height}) differs from the CSS viewport; x/y clicks still use CSS viewport coordinates, so prefer selectors when they differ.`);
    }
  } else if (result.mode === 'full_page') {
    lines.push(`Page content: ${result.contentSize.width}x${result.contentSize.height} CSS px.`);
    if (result.scaled) {
      lines.push(`The capture was additionally scaled by ${Number(result.fitScale).toFixed(3)} to fit screenshot limits; use selectors, not full-page pixel coordinates, for clicks.`);
    } else {
      lines.push('The PNG is 1:1 with CSS pixels, but x/y clicks use viewport coordinates; use a viewport screenshot or selectors when clicking from a full-page image.');
    }
  } else {
    lines.push(`Element <${result.target?.tag || 'unknown'}> captured at ${result.capturedCssSize.width}x${result.capturedCssSize.height} CSS px.`);
    lines.push('Use selectors, not element-screenshot pixel coordinates, for clicks.');
  }
  return lines.join('\n');
}
