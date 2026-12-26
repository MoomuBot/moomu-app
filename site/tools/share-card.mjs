// Run node site/tools/share-card.mjs from the repository root after changing the homepage render.
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const glass = readFileSync('site/public/assets/moomu-glass.webp').toString('base64');
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.setContent(`<!doctype html>
    <style>
      body { margin:0; height:100vh; display:grid; place-items:center; background:#000 }
      img { height:560px; width:auto }
    </style>
    <img src="data:image/webp;base64,${glass}" alt="">`);
  await page.locator('img').evaluate(img => img.decode());
  await page.screenshot({ path: 'site/public/assets/moomu-share.jpg', type: 'jpeg', quality: 96 });
} finally {
  await browser.close();
}
