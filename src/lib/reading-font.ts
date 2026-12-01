/**
 * The reader's font choice: the site's own typefaces, or OpenDyslexic.
 *
 * Kept separate from the DOM wiring in reading-font-toggle.ts so the parts
 * that decide something - what a stored value means, and which block of text
 * holds still when the font changes - can be checked directly.
 *
 * The choice is applied as an attribute on <html>, which global.css reads to
 * swap the font tokens. Three places set that attribute, and they must agree,
 * which is why the names live here:
 *
 * - an inline script in Reader.astro's <head>, so the first paint already uses
 *   the reader's font instead of reflowing once a module script runs;
 * - reading-font-toggle.ts on every `astro:after-swap`, because Astro's
 *   client-side navigation replaces every attribute on <html> with the
 *   incoming page's, and the inline script does not run again;
 * - reading-font-toggle.ts when the reader presses a toggle.
 */

/** localStorage key, alongside the reader's saved `atlas-reading-position`. */
export const READING_FONT_STORAGE_KEY = 'atlas-reading-font';

/** The attribute on <html> that global.css keys the font swap on. */
export const READING_FONT_ATTRIBUTE = 'data-reading-font';

/**
 * Dispatched on `document` after the font changes and again once the new font
 * has loaded, so anything positioned from measured text (the read-along's
 * sentence underline) can measure again.
 */
export const READING_FONT_CHANGE_EVENT = 'atlas:reading-font-change';

export type ReadingFont = 'default' | 'dyslexic';

/** Only the exact stored value turns OpenDyslexic on; anything else is the default font. */
export function parseReadingFont(raw: string | null | undefined): ReadingFont {
  return raw === 'dyslexic' ? 'dyslexic' : 'default';
}

/**
 * The saved choice. Storage can be missing or can throw (browsers refuse it
 * when site data is blocked, and in some private windows); a reader whose
 * browser will not keep a preference still gets a working page in the default
 * font.
 */
export function readReadingFont(storage: Pick<Storage, 'getItem'> | null | undefined): ReadingFont {
  try {
    return parseReadingFont(storage?.getItem(READING_FONT_STORAGE_KEY));
  } catch {
    return 'default';
  }
}

/**
 * Save the choice. The default font is saved as no entry at all, so a reader
 * who switches back leaves nothing behind. Returns false when storage refused,
 * in which case reading-font-toggle.ts still carries the choice across
 * client-side navigation, and it lasts until the next full page load.
 */
export function writeReadingFont(
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined,
  font: ReadingFont,
): boolean {
  if (!storage) return false;
  try {
    if (font === 'dyslexic') storage.setItem(READING_FONT_STORAGE_KEY, 'dyslexic');
    else storage.removeItem(READING_FONT_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/** What pressing the toggle switches to. */
export function otherReadingFont(font: ReadingFont): ReadingFont {
  return font === 'dyslexic' ? 'default' : 'dyslexic';
}

/**
 * Which block of text to hold in place while the font changes, given the
 * blocks in document order with their positions relative to the viewport.
 *
 * Changing the font re-wraps every line, so everything above the reader grows
 * or shrinks and, left alone, the passage they were reading slides off the
 * screen. The block to hold is the first one that starts inside the viewport:
 * the reader is at it or just below it. When one block fills the whole screen
 * there is no such block, and the innermost block covering the top edge is
 * held instead. Zero-height entries are skipped: they are the copy of the
 * page that the current breakpoint hides.
 *
 * Returns the block's index, or -1 when no text is on screen.
 */
export function anchorIndex(
  blocks: ReadonlyArray<{ top: number; bottom: number }>,
  viewportHeight: number,
): number {
  let covering = -1;
  for (let i = 0; i < blocks.length; i++) {
    const { top, bottom } = blocks[i];
    if (bottom <= top) continue;
    if (top >= viewportHeight) break;
    if (top >= 0) return i;
    if (bottom > 0) covering = i;
  }
  return covering;
}
