import { describe, it, expect } from 'vitest';
import {
  READING_FONT_STORAGE_KEY,
  anchorIndex,
  otherReadingFont,
  parseReadingFont,
  readReadingFont,
  writeReadingFont,
} from './reading-font';

/** A Map-backed stand-in for localStorage. */
function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

/** Storage that refuses every call, the way a browser with site data blocked does. */
const refusingStorage = {
  getItem: (): string | null => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  },
  setItem: (): void => {
    throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  },
  removeItem: (): void => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  },
};

// What a saved choice means when the reader comes back. Get this wrong and a
// reader who picked OpenDyslexic loses it on every page, or a reader who never
// touched the toggle is switched to it.
describe('the saved reading font', () => {
  // A reader who chose OpenDyslexic gets it again on the next page and the
  // next visit, which is the whole point of saving the choice.
  it('brings back OpenDyslexic for a reader who chose it', () => {
    const storage = memoryStorage();
    expect(writeReadingFont(storage, 'dyslexic')).toBe(true);
    expect(readReadingFont(storage)).toBe('dyslexic');
  });

  // Switching back has to stick as well, and should leave nothing behind in
  // the reader's browser.
  it('switching back to the default font removes the saved entry', () => {
    const storage = memoryStorage({ [READING_FONT_STORAGE_KEY]: 'dyslexic' });
    expect(writeReadingFont(storage, 'default')).toBe(true);
    expect(readReadingFont(storage)).toBe('default');
    expect(storage.items.has(READING_FONT_STORAGE_KEY)).toBe(false);
  });

  // Nothing saved, or a value this version does not recognise (a typo, a
  // future option), must mean the site's normal font rather than a guess.
  it('anything other than the saved OpenDyslexic value means the default font', () => {
    expect(readReadingFont(memoryStorage())).toBe('default');
    expect(parseReadingFont(null)).toBe('default');
    expect(parseReadingFont('')).toBe('default');
    expect(parseReadingFont('Dyslexic')).toBe('default');
    expect(parseReadingFont('serif')).toBe('default');
  });

  // Browsers that block site data throw on every storage call. The reader
  // must still get a working page in the default font, not a script error
  // that leaves the toggle dead.
  it('a browser that refuses storage gets the default font and no error', () => {
    expect(readReadingFont(refusingStorage)).toBe('default');
    expect(readReadingFont(null)).toBe('default');
    expect(writeReadingFont(refusingStorage, 'dyslexic')).toBe(false);
    expect(writeReadingFont(null, 'dyslexic')).toBe(false);
  });

  // The toggle has two states; pressing it must always flip between them.
  it('pressing the toggle flips between the two fonts', () => {
    expect(otherReadingFont('default')).toBe('dyslexic');
    expect(otherReadingFont('dyslexic')).toBe('default');
  });
});

const VIEWPORT = 800;

// Which passage holds still while the font changes. Get this wrong and the
// text the reader was in the middle of jumps off the screen the moment they
// press the toggle.
describe('anchorIndex', () => {
  // The reader is at the top of what they can see, so the first block that
  // starts on screen is held, not one further down.
  it('holds the first block that starts on screen', () => {
    const blocks = [
      { top: -900, bottom: -100 },
      { top: 40, bottom: 300 },
      { top: 320, bottom: 600 },
    ];
    expect(anchorIndex(blocks, VIEWPORT)).toBe(1);
  });

  // The page renders the chapter twice and hides one copy per breakpoint.
  // The hidden copy measures as zero-height boxes at the top of the viewport,
  // and holding one of those would hold nothing the reader can see.
  it('ignores the copy of the page that is hidden at this screen size', () => {
    const blocks = [
      { top: 0, bottom: 0 },
      { top: 0, bottom: 0 },
      { top: -400, bottom: -50 },
      { top: 120, bottom: 480 },
    ];
    expect(anchorIndex(blocks, VIEWPORT)).toBe(3);
  });

  // A long paragraph or list can fill the whole screen. Then no block starts
  // on screen, and the one the reader is inside is held: the innermost block
  // covering the top edge, so a list item wins over the list around it.
  it('holds the block the reader is inside when one fills the screen', () => {
    const blocks = [
      { top: -3000, bottom: 2000 },
      { top: -200, bottom: 1400 },
      { top: 1500, bottom: 1900 },
    ];
    expect(anchorIndex(blocks, VIEWPORT)).toBe(1);
  });

  // Above the first block or past the last there is nothing to hold, and the
  // page should be left where it is.
  it('holds nothing when no text is on screen', () => {
    expect(anchorIndex([], VIEWPORT)).toBe(-1);
    expect(anchorIndex([{ top: -500, bottom: -10 }], VIEWPORT)).toBe(-1);
    expect(anchorIndex([{ top: 900, bottom: 1200 }], VIEWPORT)).toBe(-1);
  });
});
