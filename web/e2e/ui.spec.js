// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
/* Visual design, states and accessibility contracts, on all three viewports. Spec: PROMPT.md 2.2. */
const { test, expect } = require('@playwright/test');
const { ROOK } = require('./fixtures');
const { serveDataset, preset, clickMove } = require('./helpers');

async function open(page, opts = {}) {
  await preset(page, { confirm: false, ...opts });
  await serveDataset(page, [ROOK]);
  await page.goto('/');
  await expect(page.locator('[data-sq]')).toHaveCount(64);
}
const play = async (page) => {
  await clickMove(page, 'a1a8');
  if (await page.locator('#confirm').isVisible()) await page.locator('#confirm').click();
  await expect(page.locator('#result')).toBeVisible();
};

test('theme follows the system, can be toggled, and the choice persists', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await open(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.locator('#themeToggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('first-run onboarding is at most 3 steps, dismissible and remembered', async ({ page }) => {
  await open(page, { onboarded: false });
  await expect(page.locator('#onboarding')).toBeVisible();
  expect(await page.locator('#onboarding .onboarding-step').count()).toBeLessThanOrEqual(3);
  await page.locator('#onboardingClose').click();
  await expect(page.locator('#onboarding')).toBeHidden();
  await page.reload();
  await expect(page.locator('#onboarding')).toBeHidden();
});

test('a loading skeleton shows while the data loads, then the board replaces it', async ({ page }) => {
  await preset(page);
  await page.route('**/data/{first,positions}.json', async (route) => {
    await new Promise((r) => setTimeout(r, 2500)); // long enough that a busy machine still sees the skeleton before the data arrives
    await route.fulfill({ json: { schema: 1, meta: { demo: false }, positions: [ROOK] } });
  });
  await page.goto('/');
  await expect(page.locator('#skeleton')).toBeVisible();
  await expect(page.locator('[data-sq]')).toHaveCount(64);
  await expect(page.locator('#skeleton')).toBeHidden();
});

test('the board does not jump far when the first position arrives (the opening line and chips have their rows reserved)', async ({ page }) => {
  test.skip(page.viewportSize().width >= 900, 'the stacked layout only: on the desktop grid the rows are not reserved, to keep the board large');
  await preset(page);
  await page.route('**/data/{first,positions}.json', async (route) => {
    await new Promise((r) => setTimeout(r, 1200));
    await route.fulfill({ json: { schema: 1, meta: { demo: false }, positions: [{ ...ROOK, game: { opening: 'Scandinavian Defense', eco: 'B01' } }] } });
  });
  await page.goto('/');
  await expect(page.locator('#skeleton')).toBeVisible();
  const before = await page.locator('#boardWrap').boundingBox();
  await expect(page.locator('#openingLine')).toBeVisible();
  const after = await page.locator('#boardWrap').boundingBox();
  // Without the reserved rows the board moved down by about 100 px. What is left depends on the fonts: the position line is two to four
  // lines tall on a phone (a Mac needs three, the GitHub runner's Linux fonts four, one line is 24 px), and only three are reserved.
  expect(Math.abs(after.y - before.y), 'how far the board moved when the data arrived').toBeLessThan(40);
});

test('the first position is there from the small sample while the full dataset is still loading, and the full one then arrives without a jump', async ({ page }) => {
  await preset(page, { confirm: false });
  let release;
  const gate = new Promise((r) => { release = r; });
  await page.route('**/data/positions.json', async (route) => { await gate; await route.continue(); }); // the full file is held back
  await page.goto('/');
  await expect(page.locator('[data-sq]')).toHaveCount(64);
  await expect(page.locator('#skeleton')).toBeHidden();
  await expect(page.locator('#posInfo')).toContainText('to move');
  await expect(page.locator('#dailyBtn')).toBeDisabled(); // challenges pick from every position
  await expect(page.locator('#matchCount')).toHaveText('24 positions match');
  const info = await page.locator('#posInfo').textContent(), board = await page.locator('#boardSvg').boundingBox();
  release();
  await expect(page.locator('#dailyBtn')).toBeEnabled();
  await expect(page.locator('#matchCount')).toHaveText(`${require('../data/positions.json').positions.length} positions match`);
  expect(await page.locator('#posInfo').textContent(), 'the position on the board is the same').toBe(info);
  expect(await page.locator('#boardSvg').boundingBox(), 'and the board did not move').toEqual(board);
});

test('a failed load explains itself and offers a retry that works', async ({ page }) => {
  await preset(page);
  let fail = true;
  await page.route('**/data/{first,positions}.json', (route) =>
    fail ? route.fulfill({ status: 503, body: 'down' }) : route.fulfill({ json: { schema: 1, meta: { demo: false }, positions: [ROOK] } }));
  await page.goto('/');
  await expect(page.locator('#prompt')).toContainText(/could not load/i);
  fail = false;
  await page.locator('#retry').click();
  await expect(page.locator('[data-sq]')).toHaveCount(64);
});

test('no layout shift when the result appears: the board does not move or resize', async ({ page }) => {
  await open(page);
  // where the board is in the page, not on the screen: the page may scroll to bring the result above the Next bar, which is not a layout shift
  const place = () => page.evaluate(() => { const b = document.getElementById('boardSvg').getBoundingClientRect(); return { x: b.x + scrollX, y: b.y + scrollY, width: b.width, height: b.height }; });
  const before = await place();
  await play(page);
  expect(await place()).toEqual(before);
});

test('the action bar is in view before and after the reveal, and the next button leads it', async ({ page }) => {
  await open(page);
  const vh = page.viewportSize().height;
  const inView = async () => {
    const box = await page.locator('#actionBar').boundingBox();
    return box !== null && box.y >= 0 && box.y + box.height <= vh + 1;
  };
  expect(await inView()).toBe(true);
  await play(page);
  expect(await inView()).toBe(true);
  await expect(page.locator('#next')).toBeVisible();
  await expect(page.locator('#next')).toContainText(/next/i);
});

test('the board fits the viewport: edge to edge on a phone, within the height on desktop', async ({ page }) => {
  await open(page);
  const { width, height } = page.viewportSize();
  const b = await page.locator('#boardSvg').boundingBox();
  expect(b.width).toBeCloseTo(b.height, 0);
  if (width <= 480) expect(b.width).toBeGreaterThanOrEqual(width - 1);
  else expect(b.x + b.width).toBeLessThanOrEqual(width);
  if (width >= 1100) expect(b.y + b.height).toBeLessThanOrEqual(height);
});

test.describe('the whole board is on screen when a position opens', () => {
  test.use({ serviceWorkers: 'block' });

  test('with an opening line and a chip above it, nothing of the board is under the action bar or below the fold', async ({ page }, testInfo) => {
    // As real positions are: a rating, a long opening name and the "chosen to sharpen" chip. The test above has none of the three.
    const by = { 1000: { a1a8: 0.1, g1g2: 0.6 }, 2200: { a1a8: 0.8, g1g2: 0.05 } };
    const real = (i) => ({
      ...ROOK, id: 'f' + String(i).padStart(9, '0'), player_elo: 1818, move_no: 15, phase: 'middlegame',
      game: { opening: 'Italian Game: Giuoco Pianissimo, Italian Four Knights Variation', eco: 'C50' }, maia: { ...ROOK.maia, by_elo: by },
    });
    await preset(page, { confirm: false });
    await serveDataset(page, Array.from({ length: 6 }, (_, i) => real(i)));
    const sizes = { phone: [[390, 844], [375, 812], [375, 667], [360, 640]], tablet: [[768, 1024]] }[testInfo.project.name]
      || (testInfo.project.name.includes('phone') ? [[390, 844]] : [[1280, 800], [1366, 768]]);
    for (const [w, h] of sizes) {
      const label = `${w}x${h}`;
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/');
      await expect(page.locator('[data-sq]')).toHaveCount(64);
      await expect(page.locator('#openingLine')).toBeVisible();
      await expect(page.locator('#pickChip')).toBeVisible();
      const m = await page.evaluate(() => {
        const r = (s) => document.querySelector(s).getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(document.getElementById('openingLine'));
        return { board: r('#boardSvg'), bar: r('.actionbar'), opening: r('#openingLine'), openingText: text.getBoundingClientRect(),
          scrolled: scrollY, vh: innerHeight, vw: innerWidth, sw: document.documentElement.scrollWidth };
      });
      expect(m.scrolled, `${label}: not scrolled`).toBe(0);
      expect(m.sw, `${label}: no horizontal scroll`).toBeLessThanOrEqual(w); // against w, not innerWidth: a phone widens that to fit what overflows
      expect(m.opening.height, `${label}: the opening is one line`).toBeLessThanOrEqual(30);
      if (w >= 900) expect(m.board.bottom, `${label}: the board ends on screen`).toBeLessThanOrEqual(m.vh);
      else expect(m.bar.top - m.board.bottom, `${label}: room between the board and the action bar`).toBeGreaterThanOrEqual(8);
      if (w <= 480) {
        expect(m.openingText.left, `${label}: the opening is not flush against the screen edge`).toBeGreaterThanOrEqual(12);
        expect(m.board.width, `${label}: still edge to edge`).toBeGreaterThanOrEqual(w - 1);
        // The chip's longest sentence, twice, as a stand-in for the wider fonts of Linux and Android: it wraps, it does not widen the page.
        const wide = await page.evaluate(() => {
          document.getElementById('pickChip').textContent = 'A bit above your level (about 45% find the best move) '.repeat(2);
          return document.documentElement.scrollWidth;
        });
        expect(wide, `${label}: a long chip wraps`).toBeLessThanOrEqual(w);
      }
    }
  });
});

test('after a move, the answer comes before the controls, and the button names its key only where there is a keyboard', async ({ page }) => {
  await open(page);
  await play(page);
  const m = await page.evaluate(() => {
    const top = (s) => document.querySelector(s).getBoundingClientRect().top;
    return { result: top('#result'), modes: top('.modes'), hint: getComputedStyle(document.getElementById('next'), '::after').content,
      keyboard: matchMedia('(hover: hover) and (pointer: fine)').matches };
  });
  expect(m.result, 'the answer is above the mode choice').toBeLessThan(m.modes);
  if (m.keyboard) expect(m.hint).toContain(' (');
  else expect(m.hint).toBe('none');
});

test('touch targets are at least 44x44 CSS px on a phone', async ({ page }) => {
  test.skip(page.viewportSize().width > 480, 'phone layout only');
  await open(page);
  const small = await page.evaluate(() => Array.from(document.querySelectorAll('button, select, input, summary, a[href]'))
    .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(el).visibility !== 'hidden'; }) // visually hidden helpers are 1px
    .map((el) => { const r = el.closest('label')?.getBoundingClientRect() || el.getBoundingClientRect(); return { id: el.id || el.tagName, w: Math.round(r.width), h: Math.round(r.height) }; })
    .filter((r) => r.w < 44 || r.h < 44));
  expect(small).toEqual([]);
});

test('the reveal draws labelled arrows with a legend, so colour is not the only cue', async ({ page }) => {
  await open(page);
  await play(page);
  // ROOK: you and Stockfish chose a1a8, the real player and Maia chose g1g2: two arrows, each with one pill naming its keys
  expect(await page.locator('#boardSvg .arrow').count()).toBe(2);
  const labels = await page.locator('#boardSvg .arrow-label').allTextContents();
  expect(labels.map((t) => t.replace(/\s+/g, ' ').trim()).sort()).toEqual(['R M', 'Y S']);
  const dashes = await page.locator('#boardSvg .arrow').evaluateAll((els) => new Set(els.map((e) => e.getAttribute('data-dash'))).size);
  expect(dashes).toBeGreaterThanOrEqual(2);
  await expect(page.locator('#legend')).toBeVisible();
  await expect(page.locator('#legend [data-key]')).toHaveCount(4);
  await expect(page.locator('#result .cost-bar').first()).toBeVisible();
  await expect(page.locator('#verdict')).not.toBeEmpty();
});

test.describe('the result under the board', () => {
  // one page visits the site three times: with a service worker in control (the built site installs one) the data would come from its cache, not from the route
  test.use({ serviceWorkers: 'block' });

  test('after a move, the tier, its scale, the sentence and the legend are on the same screen as the board, above the Next bar', async ({ page }, testInfo) => {
    // A position with an opening line and a pick chip, as real ones have: they push the board down, so this is the tight case.
    // The rook starts on a5, not a1: on a short screen the bottom rank is under the Next bar (the CI runner's fonts wrap the header to another
    // line, and a click on a1 landed on the bar), and Playwright would scroll to reach it, which is what this test must not do.
    const by = { 1000: { a5a8: 0.1, g1g2: 0.6 }, 2200: { a5a8: 0.8, g1g2: 0.05 } };
    const real = {
      ...ROOK, fen: '6k1/5ppp/8/R7/8/8/8/6K1 w - - 0 1', game: { opening: 'Scandinavian Defense: Modern Variation', eco: 'B01' },
      evals: { a5a8: 9999, a5a7: 300, a5a2: 120, g1g2: 0, g1f1: -5 },
      san: { a5a8: 'Ra8#', a5a7: 'Ra7', a5a2: 'Ra2', g1g2: 'Kg2', g1f1: 'Kf1' },
      maia: { ...ROOK.maia, probs: { g1g2: 0.5, g1f1: 0.3, a5a7: 0.2 }, by_elo: by },
    };
    await preset(page, { confirm: false });
    await serveDataset(page, Array.from({ length: 8 }, (_, i) => ({ ...real, id: `rook${i}` }))); // "Unseen only" is on: each round uses two (the one answered, and the one Next goes to)
    // the phone project also runs the sizes of a short phone (an SE is 375x667), where the result is under the fold until the page brings it up
    const sizes = testInfo.project.name === 'phone' ? [null, [375, 667], [360, 740]] : [null];
    for (const size of sizes) {
      if (size) await page.setViewportSize({ width: size[0], height: size[1] });
      await page.goto('/');
      await expect(page.locator('[data-sq]')).toHaveCount(64);
      await expect(page.locator('#posInfo')).not.toBeEmpty(); // the position is in
      for (const sq of ['a5', 'a7']) { // a poor move, so the marker is not at the best end; clicked where the square is, so the page is not scrolled to it first
        const b = await page.locator(`[data-sq="${sq}"]`).boundingBox();
        await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
        if (sq === 'a5') await expect(page.locator('.sel')).toHaveCount(1); // the piece is selected before the second click (on a busy machine the two came too close)
      }
      await expect(page.locator('#result')).toBeVisible();
      if (await page.evaluate(() => innerWidth >= 900)) { // two columns: the panel beside the board already shows the result
        await expect(page.locator('#quick')).toBeHidden();
        continue;
      }
      const where = () => page.evaluate(() => {
        const r = (s) => document.querySelector(s).getBoundingClientRect();
        return { board: r('#boardSvg'), quick: r('#quick'), bar: r('#quick .tier-qbar'), legend: r('#legend'), next: r('.actionbar'), vh: innerHeight, vw: innerWidth };
      });
      const label = size ? size.join('x') : 'default size';
      await expect(page.locator('#quick .tier-name')).toHaveText(await page.locator('#result .tier-line .tier-name').textContent());
      await expect.poll(async () => { const m = await where(); return m.next.top - m.legend.bottom; }, `${label}: the legend ends above the Next bar once the page has settled`).toBeGreaterThanOrEqual(0);
      const m = await where();
      expect(m.board.top, `${label}: the board is still on screen`).toBeGreaterThanOrEqual(-1);
      expect(m.quick.top, `${label}: the scale is right under the board`).toBeGreaterThanOrEqual(m.board.bottom - 1);
      expect(m.quick.top, `${label}: and close to it`).toBeLessThanOrEqual(m.board.bottom + 40);
      expect(m.bar.width, `${label}: wide enough to read`).toBeGreaterThanOrEqual(120);
      expect(m.bar.height, `${label}: tall enough to see`).toBeGreaterThanOrEqual(14);
      expect(m.bar.right).toBeLessThanOrEqual(m.vw);
      let last = -1; // let the smooth scroll finish (a tap on Next mid-scroll is fine for a person, but it makes the end position a pixel off)
      await expect.poll(async () => { const y = await page.evaluate(() => scrollY); const still = y === last; last = y; return still; }, `${label}: the page has stopped moving`).toBe(true);
      await page.locator('#next').click(); // the next position starts at the top again, not under the page the last result was shown on
      await expect.poll(() => page.evaluate(() => scrollY), `${label}: back at the top`).toBe(0);
    }
  });
});

test('arrows are not animated under prefers-reduced-motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await play(page);
  const names = await page.locator('#boardSvg .arrow').evaluateAll((els) => els.map((e) => getComputedStyle(e).animationName));
  expect(names.length).toBeGreaterThan(0);
  expect(names.every((n) => n === 'none')).toBe(true);
});

test('How it works, About and Settings are pages of their own; each opens, takes focus, and closes with Escape', async ({ page }) => {
  await open(page);
  const pages = [['help', 'helpBtn', ['How it works', 'Keyboard']], ['settings', 'settingsBtn', ['Settings']], ['about', null, ['About Guess the Move', 'The data', 'Credits and licences']]];
  for (const [name, btn, headings] of pages) {
    const view = page.locator('#' + name + 'View');
    await expect(view).toBeHidden();
    if (btn) await page.locator('#' + btn).click(); else await page.locator('footer a[href="#about"]').click();
    await expect(view).toBeVisible();
    await expect(page.locator('#gameMain')).toBeHidden();
    await expect(page.locator('#' + name + 'Title')).toBeFocused();
    for (const h of headings) await expect(view.getByRole('heading', { name: h })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(view).toBeHidden();
    await expect(page.locator('#gameMain')).toBeVisible();
  }
  await page.locator('#helpBtn').click();
  await page.locator('#helpView .pagenav a[href="#about"]').click();
  await expect(page.locator('#aboutList')).toContainText('1 positions from real Lichess games');
  await expect(page.locator('#aboutView .pagenav [aria-current=page]')).toHaveText('About');
});

test('each page: no horizontal scroll and every button and link is a comfortable target', async ({ page }) => {
  await open(page);
  for (const [name, btn] of [['help', 'helpBtn'], ['settings', 'settingsBtn'], ['stats', 'statsBtn']]) {
    await page.locator('#' + btn).click();
    await page.locator('#' + name + 'View a').last().scrollIntoViewIfNeeded().catch(() => {});
    const m = await page.evaluate((n) => {
      const view = document.getElementById(n + 'View');
      const small = [...view.querySelectorAll('.statsview-head button, .pagenav a')].map((e) => e.getBoundingClientRect()).filter((r) => r.height < 44).length;
      return { page: document.documentElement.scrollWidth > innerWidth, small };
    }, name);
    expect(m.page, name).toBe(false);
    expect(m.small, name + ': buttons and nav links under 44 px high').toBe(0);
    await page.keyboard.press('Escape');
  }
});

test('"Show the quick tour" on the help page brings the onboarding back', async ({ page }) => {
  await open(page);
  await page.locator('#helpBtn').click();
  await page.locator('#tourBtn').click();
  await expect(page.locator('#helpView')).toBeHidden();
  await expect(page.locator('#onboarding')).toBeVisible();
});

test('every credit link opens in a new tab without leaking the opener', async ({ page }) => {
  await open(page);
  await page.locator('footer a[href="#about"]').click();
  const bad = await page.$$eval('#aboutView a[href^="http"], #helpView a[href^="http"]', (as) => as.filter((a) => a.target !== '_blank' || !/noopener/.test(a.rel)).map((a) => a.href));
  expect(bad).toEqual([]);
});

test('the filter dropdowns stay inside the panel however long their options are', async ({ page }) => {
  const tags = ['real_blunder', 'real_is_best', 'maia_miss', 'maia_error', 'hard_find', 'only_move', 'real_mistake', 'trivial'];
  const long = (i) => ({ ...ROOK, id: 'f' + String(i).padStart(9, '0'), tags: [tags[i % tags.length]],
    game: { opening: 'Queen\'s Gambit Declined: Orthodox Defense, Rubinstein Attack, Carlsbad Variation', eco: 'D63' } });
  await preset(page, { confirm: false });
  await serveDataset(page, Array.from({ length: 12 }, (_, i) => long(i)));
  await page.goto('/');
  await expect(page.locator('[data-sq]')).toHaveCount(64);
  const m = await page.evaluate(() => {
    const right = (s) => document.querySelector(s).getBoundingClientRect().right;
    return { panel: right('#panel'), filters: right('#filters'), tag: right('#tag'), opening: right('#opening'), phase: right('#phase'), vw: innerWidth, sw: document.documentElement.scrollWidth };
  });
  expect(m.tag, 'Kind').toBeLessThanOrEqual(m.filters + 0.5);
  expect(m.opening, 'Opening').toBeLessThanOrEqual(m.filters + 0.5);
  expect(m.phase, 'Phase').toBeLessThanOrEqual(m.filters + 0.5);
  expect(m.filters).toBeLessThanOrEqual(m.panel + 0.5);
  expect(m.sw, 'no horizontal scroll').toBeLessThanOrEqual(m.vw);
});

test('on a large screen the board grows with the window height instead of leaving empty bands on both sides', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'sizes are set here, whatever the project');
  // positions with an opening and rating data, so the opening line and the "chosen to sharpen" chip are on screen, as in real use
  const by = { 1000: { a1a8: 0.1, g1g2: 0.6 }, 2200: { a1a8: 0.8, g1g2: 0.05 } };
  const real = (i) => ({ ...ROOK, id: 'g' + String(i).padStart(9, '0'), game: { opening: 'Scandinavian Defense: Modern Variation', eco: 'B01' }, maia: { ...ROOK.maia, by_elo: by } });
  await preset(page, { confirm: false });
  await serveDataset(page, Array.from({ length: 6 }, (_, i) => real(i)));
  await page.goto('/');
  await expect(page.locator('[data-sq]')).toHaveCount(64);
  await expect(page.locator('#openingLine')).toBeVisible();
  await expect(page.locator('#pickChip')).toBeVisible();
  const measure = async (w, h) => {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(100);
    return page.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      return { board: r('#boardSvg'), main: r('#gameMain'), panel: r('#panel'), prompt: r('#prompt'), top: r('.topbar'), vh: innerHeight, vw: innerWidth, sw: document.documentElement.scrollWidth };
    });
  };
  const small = await measure(1280, 800);
  expect(small.board.width, 'unchanged at 1280x800').toBeLessThanOrEqual(680);
  const hd = await measure(1920, 1080);
  expect(hd.board.width, 'full HD').toBeGreaterThanOrEqual(800);
  expect(hd.prompt.bottom, 'the board and its prompt are visible without scrolling').toBeLessThanOrEqual(hd.vh);
  expect(hd.main.width, 'the page uses the width').toBeGreaterThanOrEqual(1500);
  const qhd = await measure(2560, 1440);
  expect(qhd.board.width, 'QHD').toBeGreaterThanOrEqual(1100);
  expect(qhd.prompt.bottom).toBeLessThanOrEqual(qhd.vh);
  expect(qhd.main.width).toBeGreaterThanOrEqual(2000);
  expect(qhd.panel.width, 'the panel stays readable, not stretched across the leftover width').toBeLessThanOrEqual(800);
  expect(Math.abs((qhd.main.left + qhd.main.right) / 2 - qhd.vw / 2), 'centred').toBeLessThan(2);
  expect(Math.abs(qhd.board.left - qhd.top.left - 16), 'the board lines up with the header').toBeLessThan(2);
  for (const m of [small, hd, qhd]) expect(m.sw).toBeLessThanOrEqual(m.vw);
});
