// Rebuild the social card from the same wordmark, font and lime glass artwork
// as the homepage. From the repo root, run node site/tools/share-card.mjs.
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const asset = (path, mime) => 'data:' + mime + ';base64,' + readFileSync(path).toString('base64');
const font = asset('workers/edge/static/fonts/inter-latin-wght.woff2', 'font/woff2');
const glass = asset('site/public/assets/moomu-glass.webp', 'image/webp');
const wordmark = readFileSync('site/src/app/brand/logo.tsx', 'utf8').split('export function Wordmark')[1];
const svg = wordmark.match(/<svg[\s\S]*?<\/svg>/)[0].replace('{...rest}', '').replace('{title}', 'moomu').replaceAll('fillRule=', 'fill-rule=');
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
try {
  const page = await browser.newPage({ viewport: {width: 1200, height: 630} });
  await page.setContent(`<!doctype html><html lang="en"><meta charset="utf-8">
    <style>
    @font-face {font-family: Inter; src:url("${font}"); font-weight:100 900}
    body {margin:0; background:#121212; color:#f5f5f5; font-family:Inter,sans-serif}
    svg {position:absolute; left:75px; top:78px; width:225px; color:#bbf714}
    h1 {position:absolute; left:76px; top:214px; font-weight:600; font-size:79px; line-height:1.04; letter-spacing:-.052em; margin:0}
    p {position:absolute; left:80px; bottom:88px; margin:0; font-size:33px; letter-spacing:-.03em; color:#c4c4c4}
    img {position:absolute; width:554px; top:39px; right:21px}
    </style><body>${svg}
      <h1>Chat, alerts<br>and overlays.</h1>
      <p>For Twitch, Kick and YouTube.</p>
      <img src="${glass}" alt="">
    </body></html>`);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await document.querySelector('img').decode();
    if (document.fonts.size !== 1 || [...document.fonts][0].status !== 'loaded') throw Error('Missing Inter');
  });
  await page.screenshot({ path:'site/public/assets/moomu-share.jpg', type:'jpeg', quality:94 });
} finally {
  await browser.close();
}
