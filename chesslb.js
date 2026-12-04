// Schulweite Schach-Bestenliste: Spitzname + Wertungszahlen (je Kategorie), dauerhaft im privaten Repo (meta/chess.json).
// Beleidigende/anstößige Namen werden abgelehnt (Filter unten, auch mit Zahlen-/Sonderzeichen-Tricks). Lehrkräfte können Einträge löschen.
const crypto = require('crypto');
const CATS = ['bu', 'bl', 'sc', 'kl'], KEEP = 120 * 864e5, MAXN = 400;
// Lehrkraft-Code nur als Hash (wie im Spiel)
const TEACH_H = '6efb812811ec4807be04dda1464ef8c61dbe9fad93d046b1ce4138839913c959';
const BAD = ('arsch fick fotze hure hurensohn wichs schlampe nutte schwuchtel spast spasti behindert mongo missgeburt penner idiot kacke scheis scheiss ' +
  'pisser pimmel penis schwanz vagina muschi titte porno sex nazi hitler heil adolf judensau kanake neger nigger nigga negro zigeuner hakenkreuz ' +
  'fuck shit bitch dick cock cunt pussy whore slut fag retard rape vergewalt kinderf pedo paedo opfer drecks hurens bastard schwul lesbe homo ' +
  'missgeb ficker sperma kotz arschl wixx wixer wichser fickt geil nackt busen 1488 siegheil').split(/\s+/).filter(Boolean);
function normName(n) { return String(n || '').toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .replace(/[0@]/g, m => m === '0' ? 'o' : 'a').replace(/1|!|\|/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5|\$/g, 's').replace(/7/g, 't').replace(/8/g, 'b')
  .replace(/[^a-z]/g, '').replace(/(.)\1+/g, '$1'); }
function nameOk(n) { n = String(n || '').trim(); if (n.length < 2 || n.length > 14) return false; if (!/^[\p{L}\p{N} _.\-]+$/u.test(n)) return false;
  const raw = n.toLowerCase(); if (/1488|\b88\b|\bss\b|\bsa\b|\bhh\b/.test(raw)) return false;
  const x = normName(n), y = String(n).toLowerCase().replace(/[^a-zäöüß]/g, '');
  return !BAD.some(w => { const v = normName(w); return v.length >= 3 && (x.includes(v) || y.includes(w)); }); }
let D = {}, ready = false, dirty = false, meta = null;
const fails = new Map(); setInterval(() => fails.clear(), 3600000).unref();
function init(cloud) { meta = cloud; cloud.metaGet('chess', d => { if (d && typeof d === 'object') D = d; ready = true; }); if (!cloud.ON) ready = true;
  setInterval(() => { if (!dirty || !ready) return; dirty = false; const now = Date.now(); for (const k of Object.keys(D)) if (now - D[k].t > KEEP) delete D[k];
    cloud.metaPut('chess', D, ok => { if (!ok) dirty = true; }); }, 120000).unref(); }
function shutdown() { if (dirty && ready && meta) meta.metaPut('chess', D); }
function top() { const L = Object.entries(D).map(([k, e]) => ({ k: k.slice(0, 12), n: e.n, r: e.r, b: Math.max(0, ...CATS.map(c => e.r[c] || 0)) }));
  const out = { all: L.sort((a, b) => b.b - a.b).slice(0, 10).map(e => ({ k: e.k, n: e.n, r: e.b, c: CATS.find(c => e.r[c] === e.b) })) };
  for (const c of CATS) out[c] = L.filter(e => e.r[c]).sort((a, b) => b.r[c] - a.r[c]).slice(0, 10).map(e => ({ k: e.k, n: e.n, r: e.r[c] }));
  return out; }
function json(res, code, o) { res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); }
function body(req, cb) { let b = '', big = false; req.on('data', d => { b += d; if (b.length > 2000) { big = true; req.destroy(); } }); req.on('end', () => { if (big) return; try { cb(JSON.parse(b)); } catch (e) { cb(null); } }); }
function handle(req, res, url) {
  if (!url.startsWith('/chess/')) return false;
  if (req.method === 'OPTIONS') { json(res, 204, {}); return true; }
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (url === '/chess/top') { json(res, 200, top()); return true; }
  if ((fails.get(ip) || 0) > 120) { json(res, 429, { error: 'Zu viele Anfragen' }); return true; }
  fails.set(ip, (fails.get(ip) || 0) + 1);
  if (url === '/chess/score' && req.method === 'POST') { body(req, d => {
    if (!d || typeof d.id !== 'string' || !/^[a-z0-9]{10,24}$/.test(d.id) || !d.r || typeof d.r !== 'object') return json(res, 400, { error: 'Ungültig' });
    const n = String(d.n || '').trim(); if (!nameOk(n)) return json(res, 422, { error: 'Name nicht erlaubt' });
    const r = {}; for (const c of CATS) { const v = d.r[c]; if (typeof v === 'number' && isFinite(v) && v >= 100 && v <= 2800) r[c] = Math.round(v); }
    const k = crypto.createHash('sha256').update('gp3d-chess:' + d.id).digest('hex');
    if (!D[k] && Object.keys(D).length >= MAXN) { const old = Object.entries(D).sort((a, b) => a[1].t - b[1].t)[0]; if (old) delete D[old[0]]; }
    D[k] = { n, r, t: Date.now() }; dirty = true; json(res, 200, { ok: true, k: k.slice(0, 12) }); }); return true; }
  if (url === '/chess/del' && req.method === 'POST') { body(req, d => {
    if (!d || typeof d.code !== 'string' || typeof d.k !== 'string') return json(res, 400, { error: 'Ungültig' });
    const h = crypto.createHash('sha256').update('gp3d-teach:' + d.code.trim().toUpperCase()).digest('hex');
    if (h !== TEACH_H) { fails.set(ip, (fails.get(ip) || 0) + 20); return json(res, 403, { error: 'Code falsch' }); }
    let n = 0; for (const key of Object.keys(D)) if (key.startsWith(d.k)) { delete D[key]; n++; } if (n) dirty = true; json(res, 200, { ok: true, removed: n }); }); return true; }
  json(res, 404, { error: 'unbekannt' }); return true; }
function teachOk(code) { return crypto.createHash('sha256').update('gp3d-teach:' + String(code || '').trim().toUpperCase()).digest('hex') === TEACH_H; }
module.exports = { init, handle, shutdown, nameOk, teachOk };
