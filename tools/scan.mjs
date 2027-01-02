// Flat scan: reads Rightmove search + listing pages in a headless browser.
// MODE=dry  : compare scraped data with the flats already in the app, write nothing.
// MODE=live : add new flats that pass the rules, update status.json and seen.json.
import { chromium } from 'playwright';
import fs from 'node:fs';
const MODE = process.env.MODE || 'dry';
const DIR = 'flats-7k2q';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MAXRENT = Number(process.env.MAXRENT || 0); // set from a workflow variable, never stored in the repo
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(`${DIR}/${f}`, 'utf8')); } catch { return d; } };
const wr = (f, v) => fs.writeFileSync(`${DIR}/${f}`, JSON.stringify(v));
const rounds = rd('rounds.json', []), areas = rd('areas.json', []);
const files = Object.fromEntries(rounds.map((r) => [r.id, r.file]));
const data = Object.fromEntries(rounds.map((r) => [r.id, rd(r.file, [])]));
const seen = rd('seen.json', {});
const SEARCH = { 'west-hampstead': '85236', 'brook-green': '93589', 'little-venice': '70436' };
const qs = (reg, idx) => `https://www.rightmove.co.uk/property-to-rent/find.html?locationIdentifier=REGION%5E${reg}&minBedrooms=2&maxBedrooms=2${MAXRENT ? '&maxPrice=' + MAXRENT : ''}&radius=1.0&furnishTypes=furnished&dontShow=houseShare%2Cretirement&includeLetAgreed=false&sortType=6${idx ? '&index=' + idx : ''}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const decode = (arr) => { const memo = new Map(); const rv = (i) => { if (i === -1) return undefined; if (i === -2) return null; if (memo.has(i)) return memo.get(i); const v = arr[i]; let out;
  if (Array.isArray(v)) { out = []; memo.set(i, out); for (const x of v) out.push(typeof x === 'number' ? rv(x) : x); }
  else if (v && typeof v === 'object') { out = {}; memo.set(i, out); for (const [k, x] of Object.entries(v)) out[k] = typeof x === 'number' ? rv(x) : x; }
  else { out = v; memo.set(i, out); } return out; }; return rv(0); };

const inPoly = (la, lo, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [yi, xi] = poly[i], [yj, xj] = poly[j]; if ((xi > lo) !== (xj > lo) && la < ((yj - yi) * (lo - xi)) / (xj - xi) + yi) c = !c; } return c; };
const distM = (la, lo, [pla, plo]) => Math.hypot((la - pla) * 111320, (lo - plo) * 69400);
const nearEdge = (la, lo, poly) => { let m = 1e9; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; for (let t = 0; t <= 1; t += 0.1) m = Math.min(m, distM(la, lo, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])); } return m; };
const areaOf = (la, lo) => { for (const a of areas) if (inPoly(la, lo, a.poly)) return a.id; let best = null, bd = 120; for (const a of areas) { const d = nearEdge(la, lo, a.poly); if (d < bd) { bd = d; best = a.id; } } return best; };
const hashOf = (u) => (u || '').split('/').pop().replace(/\.\w+$/, '');

const b = await chromium.launch(); const ctx = await b.newContext({ locale: 'en-GB', userAgent: UA }); const p = await ctx.newPage();
const getProp = async (id) => {
  for (let t = 0; t < 2; t++) {
    try {
      const r = await p.goto(`https://www.rightmove.co.uk/properties/${id}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      if (r.status() === 404 || r.status() === 410) return { gone: true };
      await p.waitForFunction(() => window.__PAGE_MODEL, null, { timeout: 15000 });
      const s = await p.evaluate(() => window.__PAGE_MODEL.data); const pd = decode(JSON.parse(s)).propertyData;
      const top = await p.evaluate(() => (document.body.innerText || '').slice(0, 1500));
      return pd ? { pd, top } : { err: 'no propertyData' };
    } catch (e) { if (t) return { err: String(e).slice(0, 120) }; await sleep(3000); }
  } };
const rentPcm = (pd) => { const m = (pd.prices?.primaryPrice || '').replace(/,/g, '').match(/([\d.]+)\s*(pcm|pw)/i); if (!m) return null; return Math.round(m[2].toLowerCase() === 'pw' ? (Number(m[1]) * 52) / 12 : Number(m[1])); };
const toRec = (id, pd) => {
  const L = pd.location || {}; const ph = (pd.images || []).map((i) => hashOf(i.url)); const fp = hashOf(pd.floorplans?.[0]?.url);
  return { id, a: (pd.address?.displayAddress || '').split(',')[0].trim(), r: rentPcm(pd), av: pd.lettings?.letAvailableDate || '', dp: pd.lettings?.deposit ?? null, sq: pd.sizings?.[0]?.minimumSize ?? null, ba: pd.bathrooms ?? null, fp: fp || null, la: L.latitude ?? null, lo: L.longitude ?? null, f: pd.keyFeatures || [],
    st: (pd.nearestStations || []).slice(0, 3).map((s) => ({ n: s.name.replace(/ Station$/, ''), d: Math.round(s.distance * 100) / 100 })), ag: pd.customer?.branchDisplayName || '', rd: pd.listingHistory?.listingUpdateReason || '', ph, fx: false };
};
const screen = (pd, rec) => {
  if (pd.bedrooms !== 2) return 'not 2 beds';
  if (!/furnished/i.test(pd.lettings?.furnishType || '') || /unfurnished$/i.test(pd.lettings?.furnishType || '')) return 'not furnished';
  if (MAXRENT && rec.r && rec.r > MAXRENT) return 'over cap';
  if (/student/i.test(pd.lettings?.letType || '') || /students? (only|let|accommodation|property)|student-?(only|let)/i.test(`${(pd.keyFeatures || []).join(' | ')} ${pd.propertySubType || ''}`)) return 'student let';
  if (/house ?share|retirement/i.test(pd.propertySubType || '')) return 'house share';
  if (rec.la == null) return 'no coordinates';
  if (/let agreed/i.test(JSON.stringify(pd.tags || []))) return 'let agreed';
  return pd.status?.published === false || pd.status?.archived ? 'not published' : null;
};

const known = {}; for (const r of rounds) for (const x of data[r.id]) known[x.id] = { round: r.id, rec: x };
const log = [];

// 1. Search pages: collect ids
const found = {}; // id -> search area
for (const [area, reg] of Object.entries(SEARCH)) {
  for (let idx = 0, page = 0; page < 6; page++, idx += 24) {
    let r; try { r = await p.goto(qs(reg, idx), { waitUntil: 'domcontentloaded', timeout: 45000 }); await p.waitForTimeout(3500); } catch (e) { log.push(`SEARCH ${area} p${page} failed ${String(e).slice(0, 80)}`); break; }
    if (r.status() !== 200) { log.push(`SEARCH ${area} p${page} status ${r.status()}`); break; }
    const html = await p.content(); const ids = [...new Set([...html.matchAll(/\/properties\/(\d{7,10})/g)].map((m) => m[1]))];
    const fresh = ids.filter((i) => !(i in found)); fresh.forEach((i) => (found[i] = area)); console.log(`SEARCH ${area} page ${page + 1}: ${ids.length} ids, ${fresh.length} new to this run`);
    if (fresh.length === 0 || ids.length < 20) break; await sleep(1500);
  } }
console.log('SEARCH total ids', Object.keys(found).length);

// 2. Dry run: re-scrape every known flat and compare with the app
if (MODE === 'dry') {
  let ok = 0, bad = 0;
  for (const [id, k] of Object.entries(known)) {
    const g = await getProp(id); await sleep(1200);
    if (!g.pd) { console.log('CMP', id, 'FAILED', JSON.stringify(g)); bad++; continue; }
    const rec = toRec(id, g.pd), o = k.rec, diffs = [];
    if (Math.abs(rec.la - o.la) > 1e-5 || Math.abs(rec.lo - o.lo) > 1e-5) diffs.push(`coords ${rec.la},${rec.lo} vs ${o.la},${o.lo}`);
    if (rec.fp !== o.fp) diffs.push(`fp ${rec.fp} vs ${o.fp}`);
    const missing = (o.ph || []).filter((h) => !rec.ph.includes(h)); if (missing.length) diffs.push(`photos missing ${missing.length}/${o.ph.length}`);
    if (rec.r !== o.r) diffs.push(`rent ${rec.r} vs ${o.r}`);
    const area = areaOf(rec.la, rec.lo); if (area !== k.round) diffs.push(`area ${area} vs ${k.round}`);
    const sc = screen(g.pd, rec); if (sc) diffs.push(`screen says: ${sc}`);
    console.log('CMP', id, diffs.length ? 'DIFF ' + diffs.join(' | ') : 'MATCH', `photos ${rec.ph.length} (app ${(o.ph || []).length}) inSearch=${id in found}`);
    diffs.length ? bad++ : ok++;
  }
  console.log(`DRY RESULT: ${ok} match, ${bad} differ, out of ${Object.keys(known).length}`);
  const notKnown = Object.keys(found).filter((i) => !(i in known)); console.log('IDS in search but not in app:', notKnown.length, notKnown.join(','));
  await b.close(); process.exit(0);
}

// 3. Live: add new flats that pass the rules
if (!MAXRENT) { console.log('LIVE needs the MAXRENT repo variable; refusing to run without it'); await b.close(); process.exit(1); }
const now = new Date().toISOString(); let added = 0; const addedBy = {};
const baseline = Object.keys(seen).length === 0; // first live run: mark what is already on the market as seen, add nothing
if (baseline) { for (const id of Object.keys(found)) if (!(id in known)) seen[id] = { at: now, state: 'baseline' }; for (const id of Object.keys(known)) seen[id] = { at: now, state: 'in-app' }; console.log('BASELINE: marked', Object.keys(seen).length, 'ids as seen'); }
let fetched = 0;
const queues = Object.keys(SEARCH).map((a) => Object.entries(found).filter(([, x]) => x === a)); const order = [];
for (let i = 0; queues.some((q) => i < q.length); i++) for (const q of queues) if (i < q.length) order.push(q[i]);
for (const [id, area] of order) {
  if (id in known || seen[id]) continue;
  if (++fetched > 200) { log.push('fetch cap reached, rest next run'); break; }
  const g = await getProp(id); await sleep(1500);
  if (!g.pd) { log.push(`${id} ${g.gone ? 'gone' : g.err}`); continue; }
  const rec = toRec(id, g.pd); const why = screen(g.pd, rec); const round = rec.la != null ? areaOf(rec.la, rec.lo) : null;
  if (why || !round || !files[round]) { seen[id] = { at: now, state: 'skipped', why: why || 'outside areas' }; log.push(`${id} skipped: ${why || 'outside areas'}`); continue; }
  rec.o = Math.max(0, ...data[round].map((x) => x.o || 0)) + 1; data[round].push(rec); seen[id] = { at: now, state: 'added', round }; added++; addedBy[round] = (addedBy[round] || 0) + 1; log.push(`${id} ADDED to ${round}: ${rec.a} £${rec.r}`);
}
// 4. Re-check flats already in the app: remove ones that are let agreed, unpublished or removed
let gone = 0; const changed = new Set(Object.keys(addedBy));
for (const r of rounds) for (const x of [...data[r.id]].slice(0, 100)) {
  const g = await getProp(x.id); await sleep(1200);
  const letAgreed = g.pd && (/let.?agreed/i.test(JSON.stringify(g.pd.tags || [])) || g.pd.status?.published === false || g.pd.status?.archived || (!(x.id in found) && /let agreed/i.test(g.top || '')));
  if (g.gone || letAgreed) { data[r.id] = data[r.id].filter((y) => y.id !== x.id); seen[x.id] = { at: now, state: 'gone', round: r.id }; gone++; changed.add(r.id); log.push(`${x.id} GONE from ${r.id}: ${g.gone ? 'page removed' : 'let agreed/unpublished'}`); }
}
for (const r of rounds) if (changed.has(r.id)) wr(r.file, data[r.id]);
wr('seen.json', seen);
const day = Date.now() - 864e5;
const newToday = (round) => Object.values(seen).filter((s) => s.state === 'added' && s.round === round && Date.parse(s.at) > day).length;
// Viewings counts: flats every person in the private room said yes to. The room code is a secret; only counts are published.
let vw = rd('status.json', {}).vw || null;
if (process.env.ROOM) {
  try {
    const rr = await fetch(`https://flat-swipe-b234a-default-rtdb.europe-west1.firebasedatabase.app/rooms/${process.env.ROOM}/p.json`);
    const people = rr.ok ? Object.values((await rr.json()) || {}) : [];
    if (people.length) {
      const yes = (id) => people.every((q) => q.v && q.v['f' + id] === 'y');
      const a = rounds.map((r) => data[r.id].filter((y) => yes(y.id)).length);
      vw = { t: a.reduce((n, c) => n + c, 0), a, at: now };
    } else console.log('ROOM: no people found, keeping last counts');
  } catch { console.log('ROOM: could not read, keeping last counts'); }
} else console.log('ROOM: not set, skipping viewings counts');
wr('status.json', { ...(vw ? { vw } : {}), at: now, scan: now, total: rounds.reduce((n, r) => n + data[r.id].length, 0), new: rounds.reduce((n, r) => n + newToday(r.id), 0), gone: Object.values(seen).filter((v) => v.state === 'gone' && Date.parse(v.at) > day).length, areas: rounds.map((r) => ({ n: r.name, c: data[r.id].length, new: newToday(r.id) })) });
const NTFY = process.env.NTFY_TOPIC;
const push = async (title, body) => { if (!NTFY) return console.log('NTFY: no topic set, skipping'); try { const r = await fetch(`https://ntfy.sh/${NTFY}`, { method: 'POST', headers: { Title: title, Click: 'https://benedictpearce.github.io/morning-brief/flats-7k2q/' }, body }); console.log('NTFY status', r.status); } catch (e) { console.log('NTFY failed', String(e).slice(0, 80)); } };
if (process.env.NTFY_TEST) await push('Flat alerts working', 'Test message from the hourly flat scan.');
const areaName = Object.fromEntries(rounds.map((r) => [r.id, r.name]));
const addedItems = log.map((l) => l.match(/^\d+ ADDED to ([\w-]+): .*£(\d+)/)).filter(Boolean).map((m) => ({ area: areaName[m[1]] || m[1], rent: m[2] }));
const lines = addedItems.map((x) => `${x.area} · £${x.rent}`);
const areasAdded = [...new Set(addedItems.map((x) => x.area))];
const goneAreas = log.map((l) => l.match(/^\d+ GONE from ([\w-]+):/)).filter(Boolean).map((m) => areaName[m[1]] || m[1]);
const goneLines = goneAreas.map((n) => `${n} · gone`);
const goneTitle = gone === 1 && goneAreas.length === 1 ? `${goneAreas[0]} flat gone` : `${gone} flats gone`;
if (added || gone) await push(added === 1 && !gone && areasAdded.length === 1 ? `New flat: ${areasAdded[0]}` : !added ? goneTitle : `${added} new flat${added > 1 ? 's' : ''}${gone ? ', ' + gone + ' gone' : ''}`, [...lines, ...goneLines].slice(0, 8).join('\n') || 'See the app.');
console.log(log.join('\n')); console.log(`LIVE RESULT: ${added} added, ${gone} gone`);
await b.close();
