import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.route('**/json/stations/search?*', route => route.fulfill({ json: [{
    stationuuid: 'test-shanghai-101',
    name: 'Shanghai FM 101 上海动感101',
    url_resolved: 'https://example.com/fm101.mp3',
    country: 'China',
  }] }));
  await page.goto(process.env.BASE_URL || 'http://127.0.0.1:30142');
  await page.getByTitle('打开网络电台').click();
  await page.getByPlaceholder('搜索电台（如 中国之声、浙江、jazz）…').fill('上海');
  const row = page.locator('.pi-radio-row').filter({ hasText: '上海动感101' });
  await row.getByTitle('收藏', { exact: true }).click();
  await row.getByTitle('取消收藏', { exact: true }).waitFor();
  await page.reload();
  await page.locator('.pi-radio-row').filter({ hasText: '上海动感101' }).getByTitle('取消收藏', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('piweb.radio.pinned'))[0].id), 'test-shanghai-101');
  // Server persistence must survive loss of the browser's favorites cache.
  await page.evaluate(() => localStorage.removeItem('piweb.radio.pinned'));
  await page.reload();
  const saved = page.locator('.pi-radio-row').filter({ hasText: '上海动感101' });
  const removed = page.waitForResponse(r => r.url().endsWith('/api/radio/favorites') && r.request().method() === 'POST');
  await saved.getByTitle('取消收藏', { exact: true }).click();
  assert.equal((await removed).status(), 200);
  await page.reload();
  await page.waitForFunction(async () => {
    const response = await fetch('/api/radio/favorites');
    const data = await response.json();
    return !data.favorites?.some(s => s.id === 'test-shanghai-101');
  });
  console.log('PASS: searched station survives reloads and cleared browser cache; removal persists');
} finally {
  await browser.close();
}
