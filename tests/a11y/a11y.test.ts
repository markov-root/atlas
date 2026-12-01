import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';

import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { chromium, type Browser, type Page } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

// On Windows pnpm is a .cmd shim: spawn will not resolve it through
// PATHEXT, and recent Node refuses to launch .cmd files without a shell.
// The arguments here are literals, so enabling the shell is safe.
const PNPM = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const PNPM_SHELL = process.platform === 'win32';

// Boots `astro preview` against the existing dist/ and runs axe-core against
// a fixed set of representative pages. Baseline-aware: existing violations
// listed in baseline.json are ignored; new rule IDs fail the build.
//
// Re-baseline by copying the printed "Current violations" block over the
// "violations" key in baseline.json, after auditing that each new entry is
// intentional/known.

const DIST_DIR = join(process.cwd(), 'dist');
const PREVIEW_PORT = 4327;
const PREVIEW_HOST = '127.0.0.1';
const BASE_URL = `http://${PREVIEW_HOST}:${PREVIEW_PORT}`;
const BASELINE_PATH = join(process.cwd(), 'tests', 'a11y', 'baseline.json');

interface Baseline {
  global: string[];
  violations: Record<string, string[]>;
}

function readBaseline(): Baseline {
  if (!existsSync(BASELINE_PATH)) return { global: [], violations: {} };
  const raw = JSON.parse(readFileSync(BASELINE_PATH, 'utf-8'));
  return { global: raw.global ?? [], violations: raw.violations ?? {} };
}

function findFirstChapterSectionUrl(): string | null {
  // Only canonical /chapters/v<N>/<chapter-slug>/<section-slug>/ pages are
  // tested. Numeric-only entries like /chapters/01/ are legacy redirect
  // surfaces and not the production reader URL.
  const chaptersDir = join(DIST_DIR, 'chapters');
  if (!existsSync(chaptersDir)) return null;
  const versions = readdirSync(chaptersDir)
    .filter((d) => /^v\d+$/.test(d))
    .sort();
  for (const version of versions) {
    const versionDir = join(chaptersDir, version);
    if (!statSync(versionDir).isDirectory()) continue;
    for (const chapter of readdirSync(versionDir)) {
      const chapterDir = join(versionDir, chapter);
      if (!statSync(chapterDir).isDirectory()) continue;
      for (const section of readdirSync(chapterDir)) {
        const sectionPath = join(chapterDir, section);
        if (statSync(sectionPath).isDirectory()) {
          const idx = join(sectionPath, 'index.html');
          if (existsSync(idx)) {
            return `/chapters/${version}/${chapter}/${section}`;
          }
        }
      }
    }
  }
  return null;
}

async function waitForServer(url: string, timeoutMs = 30_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok || r.status === 404) return;
    } catch {
      // not yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Preview server did not become ready at ${url} within ${timeoutMs}ms`);
}

// Evaluated at module-load time so it's available when it.each builds the
// table (beforeAll runs too late for that).
const CHAPTER_URL = existsSync(DIST_DIR) ? findFirstChapterSectionUrl() : null;

const PAGE_URLS: { path: string; label: string }[] = [
  { path: '/', label: 'home' },
  { path: '/teach', label: 'teach' },
  { path: '/read', label: 'read' },
  { path: '/get-certified', label: 'get-certified' },
  { path: '/privacy-policy', label: 'privacy-policy' },
  ...(CHAPTER_URL ? [{ path: CHAPTER_URL, label: 'chapter-section' }] : []),
];

// Every page in this site must not introduce new axe-core violations
// beyond the captured baseline. If this fails on a PR, a UI change has
// degraded the experience for readers using assistive tech (screen
// readers, keyboard-only navigation, high-contrast modes). The
// baseline.json captures the known existing issues that we've decided
// to live with for now; only NEW rule IDs trigger failure, so that
// contributors get a clear, focused signal about what their change
// broke without being blamed for pre-existing issues.
describe('axe-core accessibility scan', () => {
  let server: ChildProcess | null = null;
  let browser: Browser | null = null;

  beforeAll(async () => {
    if (!existsSync(DIST_DIR)) {
      throw new Error(
        `dist/ not found at ${DIST_DIR}. Run \`pnpm build\` before \`pnpm test:a11y\`.`,
      );
    }

    server = spawn(
      PNPM,
      ['exec', 'astro', 'preview', '--port', String(PREVIEW_PORT), '--host', PREVIEW_HOST],
      { stdio: ['ignore', 'pipe', 'pipe'], env: process.env, shell: PNPM_SHELL },
    );

    await waitForServer(BASE_URL + '/', 30_000);
    browser = await chromium.launch({ headless: true });
  }, 60_000);

  afterAll(async () => {
    if (browser) await browser.close();
    if (server) {
      server.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 200));
      if (!server.killed) server.kill('SIGKILL');
    }
  });

  it.each(PAGE_URLS.map((u) => [u.path, u.label]))(
    '%s (%s) has no NEW axe violations beyond the baseline',
    async (path, label) => {
      if (!browser) throw new Error('browser not initialised');
      // axe-core/playwright needs a fresh BrowserContext per page.
      const context = await browser.newContext();
      const page: Page = await context.newPage();
      try {
        await page.goto(BASE_URL + path, { waitUntil: 'domcontentloaded', timeout: 15_000 });
        await expectNoNewViolations(page, path, label);
      } finally {
        await page.close();
        await context.close();
      }
    },
    30_000,
  );

  // The OpenDyslexic option is an accessibility feature in its own right, so
  // its behaviour is checked here against the real built reader. If these
  // fail, a reader who needs the font loses it on reload, on the next page,
  // or loses their place in the text when they switch.
  describe('reading font toggle', () => {
    const STORAGE_KEY = 'atlas-reading-font';

    // The saved font must be on <html> before the bundled scripts run, or the
    // page paints in Jost and reflows under the reader on every page load.
    // Blocking the bundles proves the inline <head> script alone applies it.
    it.skipIf(!CHAPTER_URL)(
      'applies a saved OpenDyslexic choice before any bundled script runs',
      async () => {
        if (!browser) throw new Error('browser not initialised');
        const context = await browser.newContext();
        await context.addInitScript(
          (key) => localStorage.setItem(key, 'dyslexic'),
          STORAGE_KEY,
        );
        const page = await context.newPage();
        await page.route('**/_astro/*.js', (route) => route.abort());
        try {
          await page.goto(BASE_URL + CHAPTER_URL, { waitUntil: 'load', timeout: 15_000 });
          const state = await page.evaluate(() => ({
            attribute: document.documentElement.getAttribute('data-reading-font'),
            font: getComputedStyle(document.querySelector('[data-chapter-article] p')!).fontFamily,
            preload: document.querySelector<HTMLLinkElement>('link[rel="preload"][as="font"]')
              ?.href,
          }));
          expect(state.attribute).toBe('dyslexic');
          expect(state.font).toMatch(/^"?OpenDyslexic/);
          // The preloaded URL must be the file the stylesheet asks for, or the
          // reader downloads the font twice.
          expect(state.preload, 'the saved font is preloaded').toBeTruthy();
          const response = await page.request.get(state.preload!);
          expect(response.status()).toBe(200);
          await page.unroute('**/_astro/*.js');
          await page.reload({ waitUntil: 'load' });
          const loaded = await page.evaluate(async () => {
            await document.fonts.ready;
            return performance
              .getEntriesByType('resource')
              .filter((entry) => /opendyslexic-latin-400-normal/.test(entry.name))
              .map((entry) => entry.name);
          });
          // Raw count, not distinct URLs: a preload whose credentials mode
          // does not match the stylesheet's fetch is not reused, and the same
          // URL is fetched a second time.
          expect(loaded.length, 'one regular OpenDyslexic download, not two').toBe(1);
        } finally {
          await page.close();
          await context.close();
        }
      },
      30_000,
    );

    // The whole journey a reader takes: turn it on, keep reading in place,
    // follow a link to the next section, turn it off. Each step is a way the
    // font has been lost or the page has jumped in a naive implementation.
    it.skipIf(!CHAPTER_URL)(
      'switches on, keeps the reader in place, survives navigation, and switches off',
      async () => {
        if (!browser) throw new Error('browser not initialised');
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        const toggle = page.locator('[data-reading-font-toggle]:visible');
        const pressedStates = () =>
          page.$$eval('[data-reading-font-toggle]', (buttons) =>
            buttons.map((button) => button.getAttribute('aria-pressed')),
          );
        try {
          await page.goto(BASE_URL + CHAPTER_URL, { waitUntil: 'load', timeout: 15_000 });
          await page.waitForFunction(() => document.fonts.status === 'loaded');
          expect(await toggle.getAttribute('aria-pressed')).toBe('false');

          // Scroll a paragraph from the middle of the section to the top of the
          // screen. Its top just inside the viewport makes it the first block
          // that starts on screen, which is the block the toggle holds,
          // whatever the paragraphs around it look like.
          const before = await page.evaluate(() => {
            const paragraphs = document.querySelectorAll('#reader-content [data-chapter-article] p');
            const target = paragraphs[Math.floor(paragraphs.length / 2)] as HTMLElement;
            target.dataset.testAnchor = '';
            window.scrollTo({ top: target.getBoundingClientRect().top + window.scrollY - 1, behavior: 'instant' });
            return target.getBoundingClientRect().top;
          });

          await toggle.click();
          await page.waitForFunction(
            () => document.documentElement.getAttribute('data-reading-font') === 'dyslexic',
          );
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(200);

          expect(await pressedStates()).toEqual(['true', 'true']);
          expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBe(
            'dyslexic',
          );
          const after = await page.evaluate(() => ({
            font: getComputedStyle(document.querySelector('[data-test-anchor]')!).fontFamily,
            top: document.querySelector('[data-test-anchor]')!.getBoundingClientRect().top,
            loaded: document.fonts.check('1em OpenDyslexic'),
          }));
          expect(after.font).toMatch(/^"?OpenDyslexic/);
          expect(after.loaded).toBe(true);
          expect(
            Math.abs(after.top - before),
            'the paragraph being read stays where it was on screen',
          ).toBeLessThanOrEqual(2);

          // With the font on, the page must not pick up violations the
          // default font does not have.
          await expectNoNewViolations(page, CHAPTER_URL!, 'chapter-section');

          // Astro's client-side navigation replaces every attribute on <html>.
          // The marker shows the page was swapped rather than reloaded, so the
          // re-apply path is the one under test.
          await page.evaluate(() => ((window as unknown as { __swap: boolean }).__swap = true));
          const from = page.url();
          await page.locator('#reader-content nav a', { hasText: 'Next' }).click();
          await page.waitForURL((url) => url.href !== from);
          await page.waitForFunction(() => document.querySelector('[data-chapter-article]'));
          expect(
            await page.evaluate(() => (window as unknown as { __swap?: boolean }).__swap),
            'navigation was a client-side swap',
          ).toBe(true);
          expect(
            await page.evaluate(() => document.documentElement.getAttribute('data-reading-font')),
          ).toBe('dyslexic');
          expect(await pressedStates()).toEqual(['true', 'true']);
          // The same swap used to drop the `js` class, hiding everything marked
          // `.if-js`: the section feedback widget vanished after one link.
          expect(
            await page.evaluate(
              () => !!document.querySelector<HTMLElement>('[data-feedback-section]')?.offsetParent,
            ),
            'the feedback widget is still shown after a client-side navigation',
          ).toBe(true);

          await toggle.click();
          await page.waitForFunction(
            () => !document.documentElement.hasAttribute('data-reading-font'),
          );
          expect(await pressedStates()).toEqual(['false', 'false']);
          expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBeNull();
        } finally {
          await page.close();
          await context.close();
        }
      },
      60_000,
    );

    // On a phone the toggle lives in the bottom bar as an icon. It needs a
    // name a screen reader can announce and must work there too.
    it.skipIf(!CHAPTER_URL)(
      'works from the mobile bottom bar with an announced name',
      async () => {
        if (!browser) throw new Error('browser not initialised');
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        try {
          await page.goto(BASE_URL + CHAPTER_URL, { waitUntil: 'load', timeout: 15_000 });
          const toggle = page.getByRole('button', { name: 'OpenDyslexic font' }).filter({
            visible: true,
          });
          expect(await toggle.count()).toBe(1);
          await toggle.click();
          await page.waitForFunction(
            () => document.documentElement.getAttribute('data-reading-font') === 'dyslexic',
          );
          expect(await toggle.getAttribute('aria-pressed')).toBe('true');
          const font = await page.evaluate(
            () =>
              getComputedStyle(document.querySelector('#mobile-layout [data-chapter-article] p')!)
                .fontFamily,
          );
          expect(font).toMatch(/^"?OpenDyslexic/);
        } finally {
          await page.close();
          await context.close();
        }
      },
      30_000,
    );
  });
});

/** Fails the test if axe finds rule IDs on this page that the baseline does not accept. */
async function expectNoNewViolations(page: Page, path: string, label: string): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'])
    .analyze();

  const currentRuleIds = [...new Set(results.violations.map((v) => v.id))].sort();
  const { global: globalBase, violations } = readBaseline();
  const labelBase = violations[label] ?? [];
  const newViolations = currentRuleIds.filter(
    (id) => !globalBase.includes(id) && !labelBase.includes(id),
  );

  if (newViolations.length > 0) {
    const detail = newViolations
      .map((id) => {
        const v = results.violations.find((x) => x.id === id)!;
        const sample = v.nodes[0]?.html?.slice(0, 200) ?? '';
        return `  - ${id}: ${v.description}\n    Sample: ${sample}`;
      })
      .join('\n');
    console.error(
      `\nNew accessibility violations on ${label} (${path}):\n${detail}\n` +
        `\nAll current rule IDs for this page: ${JSON.stringify(currentRuleIds)}\n` +
        `If these are expected, add the new IDs to baseline.json under "violations.${label}" (or "global" if they appear on every page).`,
    );
  }

  expect(newViolations, `New a11y violations on ${label} (${path})`).toEqual([]);
}
