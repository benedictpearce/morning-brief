import { chromium } from 'playwright';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const b = await chromium.launch(); const ctx = await b.newContext({ locale: 'en-GB', userAgent: UA }); const p = await ctx.newPage();
const decode = (arr) => { const memo = new Map(); const rv = (i) => { if (i === -1) return undefined; if (i === -2) return null; if (memo.has(i)) return memo.get(i); const v = arr[i]; let out;
  if (Array.isArray(v)) { out = []; memo.set(i, out); for (const x of v) out.push(typeof x === 'number' ? rv(x) : x); }
  else if (v && typeof v === 'object') { out = {}; memo.set(i, out); for (const [k, x] of Object.entries(v)) out[k] = typeof x === 'number' ? rv(x) : x; }
  else { out = v; memo.set(i, out); } return out; }; return rv(0); };
const ids = async (u) => { await p.goto(u, { waitUntil: 'domcontentloaded', timeout: 45000 }); await p.waitForTimeout(3500); const h = await p.content(); return [...new Set([...h.matchAll(/\/properties\/(\d{7,10})/g)].map((m) => m[1]))]; };
const base = (la) => `https://www.rightmove.co.uk/property-to-rent/find.html?locationIdentifier=REGION%5E85236&minBedrooms=2&maxBedrooms=2&radius=1.0&includeLetAgreed=${la}&sortType=6`;
const withLA = await ids(base('true')), without = new Set(await ids(base('false')));
const cand = withLA.filter((i) => !without.has(i)).slice(0, 3); console.log('LETAGREED candidates', cand.join(','));
for (const id of cand) { await p.goto(`https://www.rightmove.co.uk/properties/${id}`, { waitUntil: 'domcontentloaded' }); await p.waitForFunction(() => window.__PAGE_MODEL, null, { timeout: 15000 });
  const pd = decode(JSON.parse(await p.evaluate(() => window.__PAGE_MODEL.data))).propertyData; const j = (x) => JSON.stringify(x);
  console.log('LA', id, 'status', j(pd.status), 'tags', j(pd.tags), 'prices', j(pd.prices).slice(0, 200), 'lettings', j(pd.lettings).slice(0, 200), 'misInfo', j(pd.misInfo));
  const m = j(pd).match(/.{60}let agreed.{60}/i); console.log('LA-text', id, m && m[0]); }
await b.close();
