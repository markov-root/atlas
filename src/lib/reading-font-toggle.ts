/**
 * The reader's OpenDyslexic toggle: the buttons, the saved choice, and keeping
 * the reader's place while the text reflows. What a saved value means and
 * which block holds still are decided in reading-font.ts; how the attribute
 * gets onto <html> before the first paint is explained there too.
 */

import {
  READING_FONT_ATTRIBUTE,
  READING_FONT_CHANGE_EVENT,
  READING_FONT_STORAGE_KEY,
  anchorIndex,
  otherReadingFont,
  parseReadingFont,
  readReadingFont,
  writeReadingFont,
  type ReadingFont,
} from './reading-font';

const TOGGLE = '[data-reading-font-toggle]';

/**
 * The blocks a reader's place is measured against: the section text in both
 * layouts, including the note drill-down that replaces it.
 */
const READING_BLOCKS =
  ':is(#reader-content, #mobile-layout) :is(p, li, h1, h2, h3, h4, figure, blockquote, pre, table)';

/** localStorage, or null when the browser refuses access to it. */
function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function currentFont(): ReadingFont {
  return parseReadingFont(document.documentElement.getAttribute(READING_FONT_ATTRIBUTE));
}

/** Every copy of the toggle (one per layout) reports the font actually on screen. */
function syncToggles(font: ReadingFont = currentFont()): void {
  for (const button of document.querySelectorAll<HTMLElement>(TOGGLE)) {
    button.setAttribute('aria-pressed', String(font === 'dyslexic'));
  }
}

/**
 * The font this page is showing, carried across client-side navigation. Null
 * until the reader changes it here; the saved choice covers that case.
 */
let chosen: ReadingFont | null = null;

function applyFont(font: ReadingFont): void {
  chosen = font;
  const root = document.documentElement;
  if (font === 'dyslexic') root.setAttribute(READING_FONT_ATTRIBUTE, 'dyslexic');
  else root.removeAttribute(READING_FONT_ATTRIBUTE);
  syncToggles(font);
}

type Anchor = { block: Element; top: number };

function captureAnchor(): Anchor | null {
  const blocks = Array.from(document.querySelectorAll(READING_BLOCKS));
  const rects = blocks.map((block) => block.getBoundingClientRect());
  const index = anchorIndex(rects, window.innerHeight);
  return index < 0 ? null : { block: blocks[index], top: rects[index].top };
}

/** Scroll by however far the held block moved, so it is back where the reader left it. */
function restoreAnchor(anchor: Anchor | null): void {
  if (!anchor?.block.isConnected) return;
  const moved = anchor.block.getBoundingClientRect().top - anchor.top;
  if (Math.abs(moved) >= 1) window.scrollBy({ top: moved, behavior: 'instant' });
}

function announceChange(font: ReadingFont): void {
  document.dispatchEvent(new CustomEvent(READING_FONT_CHANGE_EVENT, { detail: { font } }));
}

/** Resolves once the font files the page now needs have arrived. */
async function fontsLoaded(): Promise<void> {
  // Laying the page out is what makes the browser request the faces it needs.
  void document.body.offsetHeight;
  try {
    await document.fonts.ready;
  } catch {
    // Font loading is best effort; the text is readable in the fallback.
  }
}

/**
 * Switch the font and keep the reader's place.
 *
 * OpenDyslexic is only downloaded once something on the page uses it, so on
 * the first switch the text reflows twice: now, in the fallback font, and
 * again when the file arrives. The held block is restored after each. The
 * second restore is skipped if the page has scrolled in between, either by
 * the reader or by the browser's own scroll anchoring, which has then already
 * done this job.
 */
async function changeFont(font: ReadingFont, { save }: { save: boolean }): Promise<void> {
  const anchor = captureAnchor();
  applyFont(font);
  if (save) writeReadingFont(storage(), font);
  restoreAnchor(anchor);
  announceChange(font);

  const scrolled = window.scrollY;
  await fontsLoaded();
  if (currentFont() !== font) return;
  if (window.scrollY === scrolled) restoreAnchor(anchor);
  announceChange(font);
}

document.addEventListener('click', (event) => {
  if (!(event.target instanceof Element) || !event.target.closest(TOGGLE)) return;
  void changeFont(otherReadingFont(currentFont()), { save: true });
});

// Astro's client-side navigation replaces every attribute on <html> with the
// incoming page's, which would drop the font on the first link the reader
// follows. The inline <head> script does not run again on these navigations,
// so re-apply the choice here, before the new page is painted. The in-page
// choice wins over storage, so a reader whose browser refuses to save it
// keeps the font until the next full load instead of losing it on this link.
document.addEventListener('astro:after-swap', () => {
  applyFont(chosen ?? readReadingFont(storage()));
});

// Each page arrives with fresh toggle buttons; mark them pressed or not.
document.addEventListener('astro:page-load', () => syncToggles());

// The reader changed the font in another tab. Follow it, so that tabs never
// disagree and this one does not switch by surprise on its next navigation.
window.addEventListener('storage', (event) => {
  if (event.key !== null && event.key !== READING_FONT_STORAGE_KEY) return;
  const font = readReadingFont(storage());
  if (font !== currentFont()) void changeFont(font, { save: false });
});

syncToggles();
