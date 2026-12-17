import { expect, test, type Page } from '@playwright/test';

async function openDemo(page: Page, query = '') {
  await page.goto(`/${query}`);
  await expect(page.locator('.card').first()).toBeFocused(); // the demo card
  await page.keyboard.press('Enter');
  await expect(page.locator('.episode')).toHaveCount(3);
}

async function playbackTime(page: Page): Promise<number> {
  return page.evaluate(() => document.querySelector('video')?.currentTime ?? 0);
}

test('opens the demo feed with the keyboard and plays fMP4 through MSE', async ({ page }) => {
  await openDemo(page);
  await expect(page.locator('.episode').first()).toBeFocused();
  await page.keyboard.press('Enter');

  await expect.poll(() => playbackTime(page), { timeout: 30_000 }).toBeGreaterThan(3);
  await page.keyboard.press('i');
  await expect(page.locator('.stats')).toContainText('MSE (Blue Line player)');
  await expect(page.locator('.stats')).toContainText('fMP4 (passthrough)');
});

test('plays MPEG-TS with packed audio through the transmuxer, and seeks', async ({ page }) => {
  await openDemo(page);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => playbackTime(page), { timeout: 30_000 }).toBeGreaterThan(2);

  await page.keyboard.press('ArrowRight'); // +30 s
  await expect.poll(() => playbackTime(page), { timeout: 30_000 }).toBeGreaterThan(33);
  await page.keyboard.press('ArrowUp'); // stats, for remotes without an Info key
  await expect(page.locator('.stats')).toContainText('TS → fMP4 (transmuxed)');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('.stats')).toBeHidden();
  await expect(page.locator('.player-error')).toBeHidden();
});

test('plays muxed MPEG-TS (frames split across PES packets)', async ({ page }) => {
  await openDemo(page);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  // Past the first segment boundary (about 10 s) without a stall.
  await expect.poll(() => playbackTime(page), { timeout: 45_000 }).toBeGreaterThan(12);
  await expect(page.locator('.player-error')).toBeHidden();
});

test('Back leaves the player and restores focus to the episode', async ({ page }) => {
  await openDemo(page);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator('.player')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.player')).toHaveCount(0);
  await expect(page.locator('.episode').nth(1)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.home')).toBeVisible();
});

test('speaks Danish with ?lang=da', async ({ page }) => {
  await openDemo(page, '?lang=da');
  await expect(page.locator('.show-count')).toHaveText('3 afsnit');
  await expect(page.locator('html')).toHaveAttribute('lang', 'da');
});

test('reports a feed that cannot be read', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('ArrowUp'); // from the demo card to the address field
  await page.keyboard.press('Enter'); // start editing, as OK does on a remote
  await page.keyboard.type('not a url');
  await page.keyboard.press('Enter');
  await expect(page.locator('.status.error')).toBeVisible();
});

test('the focus ring of an episode fits inside the scrolling list', async ({ page }) => {
  await openDemo(page);
  await expect(page.locator('.episode').first()).toBeFocused();
  // The list clips what overflows it, and the focused row grows a little.
  const room = await page.evaluate(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300)); // let the focus transition end
    const list = document.querySelector('.episode-list')?.getBoundingClientRect();
    const row = document.activeElement?.getBoundingClientRect();
    if (!list || !row) return null;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const ring = 0.35 * rem; // the outer edge of the focus box-shadow
    return {
      left: row.left - list.left - ring,
      right: list.right - row.right - ring,
      top: row.top - list.top - ring,
    };
  });
  expect(room).not.toBeNull();
  expect(room?.left).toBeGreaterThanOrEqual(0);
  expect(room?.right).toBeGreaterThanOrEqual(0);
  expect(room?.top).toBeGreaterThanOrEqual(0);
});
