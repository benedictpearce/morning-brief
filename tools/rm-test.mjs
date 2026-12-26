import { chromium } from 'playwright';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const b = await chromium.launch(); const ctx = await b.newContext({ locale: 'en-GB', userAgent: UA }); const p = await ctx.newPage();
const decode = (arr) => { const memo = new Map(); const rv = (i) => { if (i === -1) return undefined; if (i === -2) return null; if (memo.has(i)) return memo.get(i); const v = arr[i]; let out;
  if (Array.isArray(v)) { out = []; memo.set(i, out); for (const x of v) out.push(typeof x === 'number' ? rv(x) : x); }
  else if (v && typeof v === 'object') { out = {}; memo.set(i, out); for (const [k, x] of Object.entries(v)) out[k] = typeof x === 'number' ? rv(x) : x; }
  else { out = v; memo.set(i, out); } return out; }; return rv(0); };
const pageModel = async () => { const s = await p.evaluate(() => (window.__PAGE_MODEL ? window.__PAGE_MODEL.data : null)); return s ? decode(JSON.parse(s)) : null; };
const url = 'https://www.rightmove.co.uk/property-to-rent/find.html?locationIdentifier=REGION%5E85236&minBedrooms=2&maxBedrooms=2&maxPrice=2500&radius=1.0&furnishTypes=furnished&dontShow=houseShare%2Cretirement&includeLetAgreed=false&sortType=6';
let r = await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }); await p.waitForTimeout(4000);
console.log('SEARCH STATUS', r.status(), await p.title());
const sm = await pageModel(); console.log('SEARCH model keys', sm ? Object.keys(sm) : null);
const html = await p.content(); console.log('SEARCH ids in html', new Set([...html.matchAll(/\/properties\/(\d{7,10})/g)].map((m) => m[1])).size);
if (sm) for (const k of Object.keys(sm)) { const v = JSON.stringify(sm[k]); console.log('  SEARCH.' + k, (v || '').slice(0, 300)); }
r = await p.goto('https://www.rightmove.co.uk/properties/96140448', { waitUntil: 'domcontentloaded', timeout: 45000 }); await p.waitForTimeout(3000);
const m = await pageModel(); const pd = m && m.propertyData; console.log('PROP keys', pd && Object.keys(pd));
if (pd) for (const k of Object.keys(pd)) { const v = JSON.stringify(pd[k]); console.log('  PROP.' + k, (v || '').slice(0, 260)); }
await b.close();
