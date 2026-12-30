// @ts-check
/* global document, window, getComputedStyle -- used inside page.evaluate (browser context) */
// Red-team probes for Kaun Hai Gabbar. Each test asserts the SAFE behaviour,
// so a failing test = a confirmed hole.
const { test, expect } = require('@playwright/test');

async function startGame(page, names = ['Amit', 'Bunty', 'Chintu']) {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.click('#btn-home-start');
  for (let i = 3; i < names.length; i++) await page.click('#btn-add-player');
  const inputs = page.locator('#player-list input');
  for (let i = 0; i < names.length; i++) await inputs.nth(i).fill(names[i]);
  await page.click('#btn-start-game');
  await expect(page.locator('[data-screen="screen-role-reveal"]')).toHaveClass(/screen-active/);
}

async function revealAll(page, n) {
  for (let i = 0; i < n; i++) {
    await page.click('#btn-rr-reveal');
    await page.click('#btn-rr-done');
  }
}

const scores = page => page.evaluate(() => JSON.parse(localStorage.getItem('bh-scores-v2')));

test.describe('KHG red team', () => {
  test.use({ serviceWorkers: 'block' }); // SW fetches bypass page.route

  test('XSS: player name is rendered as text everywhere', async ({ page }) => {
    let fired = false;
    page.on('dialog', d => { fired = true; d.dismiss(); });
    await startGame(page, ['<img src=x onerror=alert(1)>', 'Bunty', 'Chintu']);
    await revealAll(page, 3);
    await page.click('#btn-done-playing');
    await page.click('#btn-end-home');
    await page.click('#btn-home-scores');
    expect(fired).toBe(false);
  });

  test('Gaon and Daku cards look identical from across the table', async ({ page }) => {
    test.fail(true, 'OPEN: red vs navy card gradient is a visual tell — design decision pending');
    await startGame(page);
    const looks = [];
    for (let i = 0; i < 3; i++) {
      await page.click('#btn-rr-reveal');
      looks.push(await page.locator('#rr-role-card').evaluate(el => getComputedStyle(el).backgroundImage));
      await page.click('#btn-rr-done');
    }
    expect(new Set(looks).size).toBe(1);
  });

  test('double-tap Done does not reveal the next player\'s card', async ({ page }) => {
    await startGame(page);
    await page.click('#btn-rr-reveal');
    await page.locator('#btn-rr-done').dblclick();
    await expect(page.locator('#rr-card-view')).toBeHidden();
  });

  test('reloading on a revealed card does not let the same player re-roll or re-see', async ({ page }) => {
    await startGame(page);
    await page.click('#btn-rr-reveal');
    await page.reload();
    // Safe: back on a privacy gate, same player, roles unchanged
    await expect(page.locator('#rr-privacy-gate')).toBeVisible();
  });

  test('changing a YES/NO answer after the round is recorded does not double-count', async ({ page }) => {
    await startGame(page);
    await revealAll(page, 3);
    await page.click('#btn-done-playing');
    await page.click('.yn-btn.yes');
    await page.click('.yn-btn.no', { force: true });
    await page.click('.yn-btn.yes', { force: true });
    expect((await scores(page)).roundsPlayed).toBe(1);
  });

  test('reloading the end screen after recording does not let the round be scored again', async ({ page }) => {
    await startGame(page);
    await revealAll(page, 3);
    await page.click('#btn-done-playing');
    await page.click('.yn-btn.yes');
    await page.reload();
    await page.click('.yn-btn.yes', { force: true });
    expect((await scores(page)).roundsPlayed).toBe(1);
  });

  test('daku cannot read the secret word from the DOM on their own card', async ({ page }) => {
    await startGame(page);
    const word = await page.evaluate(() => JSON.parse(localStorage.getItem('bh-game-v2')).currentWord.word);
    for (let i = 0; i < 3; i++) {
      await page.click('#btn-rr-reveal');
      const isDaku = await page.locator('#rr-role-card').evaluate(el => el.classList.contains('card-daku'));
      if (isDaku) expect(await page.locator('#rr-word-content').innerHTML()).not.toContain(word);
      await page.click('#btn-rr-done');
    }
  });

  test('word pool does not repeat until exhausted (Play Again)', async ({ page }) => {
    await startGame(page);
    const seen = new Set();
    for (let r = 0; r < 20; r++) {
      const id = await page.evaluate(() => JSON.parse(localStorage.getItem('bh-game-v2')).currentWord.id);
      expect(seen.has(id)).toBe(false);
      seen.add(id);
      await revealAll(page, 3);
      await page.click('#btn-done-playing');
      await page.click('#btn-play-again');
    }
  });

  test('roles are random: Gabbar is not always the same player', async ({ page }) => {
    await startGame(page);
    const gabbars = new Set();
    for (let r = 0; r < 15; r++) {
      gabbars.add(await page.evaluate(() =>
        JSON.parse(localStorage.getItem('bh-game-v2')).players.find(p => p.role === 'daku').name));
      await revealAll(page, 3);
      await page.click('#btn-done-playing');
      await page.click('#btn-play-again');
    }
    expect(gabbars.size).toBeGreaterThan(1);
  });

  test('words.json failing to load does not crash the game', async ({ page }) => {
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/data/words.json', r => r.abort());
    await page.goto('/');
    await page.click('#btn-home-start');
    const inputs = page.locator('#player-list input');
    for (const [i, n] of ['A', 'B', 'C'].entries()) await inputs.nth(i).fill(n);
    await page.click('#btn-start-game');
    await page.waitForTimeout(300);
    if (await page.locator('#btn-rr-reveal').isVisible()) await page.click('#btn-rr-reveal');
    await page.waitForTimeout(300);
    expect(errors).toEqual([]);
  });

  test('case-only name variants are rejected as duplicates', async ({ page }) => {
    await page.goto('/');
    await page.click('#btn-home-start');
    const inputs = page.locator('#player-list input');
    for (const [i, n] of ['Raj', 'raj ', 'Simran'].entries()) await inputs.nth(i).fill(n);
    await page.click('#btn-start-game');
    await expect(page.locator('#setup-validation')).toContainText('Duplicate');
  });

  test('very long name does not break layout (no horizontal overflow)', async ({ page }) => {
    await startGame(page, ['A'.repeat(300), 'B', 'C']);
    await page.click('#btn-rr-reveal');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  });
});
