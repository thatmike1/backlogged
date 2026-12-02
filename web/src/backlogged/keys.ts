// one answer to "should a page shortcut ignore this key": he is typing, a panel is open, or a
// modifier is held. an open panel is any open <dialog> or any element marked data-shortcut-scope
// (the rating panel is a non-modal popover, so it marks itself while open).

export const shortcutScope = 'data-shortcut-scope';

interface Options {
  /** let Ctrl through, for shortcuts like Ctrl+Z that the page handles itself */
  ctrl?: boolean;
}

export function isTyping(target: EventTarget | null) {
  return target instanceof HTMLElement
    && (target.isContentEditable || target.closest('input, select, textarea, [contenteditable]:not([contenteditable=false])') !== null);
}

export function panelOpen() {
  return document.querySelector(`dialog[open], [${shortcutScope}]`) !== null;
}

/** true when a page-level shortcut should leave this key alone */
export function ignoreShortcut(event: KeyboardEvent, { ctrl = false }: Options = {}) {
  return event.defaultPrevented || event.repeat || event.isComposing
    || event.altKey || event.metaKey || (event.ctrlKey && !ctrl)
    || panelOpen() || isTyping(event.target);
}
