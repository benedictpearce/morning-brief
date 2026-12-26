import { chromium } from 'playwright';
const id = '94973226';
const b = await chromium.launch();
const ctx = await b.newContext({ locale: 'en-GB', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36' });
const p = await ctx.newPage();
await p.goto('https://www.rightmove.co.uk/properties/' + id, { waitUntil: 'domcontentloaded', timeout: 45000 });
await p.waitForTimeout(4000);
const html = await p.content();
const urls = [...new Set([...html.matchAll(/https:\/\/media\.rightmove\.co\.uk\/[^"'\s\\<>)]*property-photo[^"'\s\\<>)]*/g)].map(m=>m[0]))];
console.log('PHOTOS', urls.length); urls.slice(0,8).forEach(u=>console.log('  ', u));
for (const k of ['latitude','"lat"','lng','longitude','staticmap','maps.googleapis','__NEXT_DATA__','PAGE_MODEL','center=']) {
  const i = html.indexOf(k); console.log('KEY', k, i, i>=0 ? html.slice(Math.max(0,i-80), i+160).replace(/\s+/g,' ') : '');
}
await b.close();
