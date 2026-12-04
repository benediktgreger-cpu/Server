// Spielstand-Codes für Pool-Geräte: der Fortschritt liegt unter einem zufälligen Code (z. B. WOLKE-TIGER-482),
// ohne Name, ohne Passwort. Dauerhaft gespeichert in einem PRIVATEN GitHub-Repository (Umgebungsvariablen GH_TOKEN, GH_REPO).
// Im Repo steht nur ein Hash des Codes – wer das Repo sieht, kann damit keinen Spielstand laden. Nach 90 Tagen ohne Nutzung wird gelöscht.
const https = require('https'), http = require('http');
const MOCK = process.env.GH_API_MOCK || '';   // nur für Tests: z. B. localhost:3999
const crypto = require('crypto');
const TOKEN = process.env.GH_TOKEN || '', REPO = process.env.GH_REPO || '', BRANCH = process.env.GH_BRANCH || 'main';
const ON = !!(TOKEN && REPO), SHARDS = 64, KEEP = 90 * 864e5, MAX_CODES = 6000, MAX_BYTES = 40000;
const WORDS = ('AFFE ANKER APFEL BAGGER BALL BANANE BAER BERG BIENE BIRNE BLITZ BLUME BOOT BRILLE BRUECKE BUCH BURG DACHS DRACHE ELCH ENTE ERDBEERE ESEL EULE FALKE FEDER FELS FISCH FLOH FROSCH FUCHS GANS GEIST GIRAFFE GITARRE GLOCKE HAI HAMMER HASE HECHT HIRSCH HONIG HUND HUT IGEL INSEL JAGUAR JETTE KAKTUS KAMEL KATZE KERZE KIWI KOALA KOMET KRAKE KRONE KUH LACHS LAMA LAMPE LEOPARD LOEWE LUCHS MAUS MELONE MOND MOTTE MUSCHEL NASHORN NEBEL NUSS OTTER PANDA PAPAGEI PILZ PINGUIN PIRAT PLANET PONY PUMA QUALLE RABE RAKETE RAUPE REGEN RIESE ROBBE ROBOTER ROSE SALAMI SATURN SCHAF SCHNEE SCHWAN SEGEL SONNE SPATZ SPECHT STERN STORCH STURM TAUBE TIGER TOMATE TROMMEL TULPE TURM UHU VULKAN WAL WALROSS WELLE WOLF WOLKE WURM YAK ZEBRA ZITRONE ZWERG ADLER AMSEL BIBER DELFIN FALTER GECKO HUMMEL KRANICH LIBELLE MARDER MOEWE NATTER OKAPI SPINNE WIESEL').split(' ');
const hash = c => crypto.createHash('sha256').update('gp3d:' + c).digest('hex');
const shardOf = h => parseInt(h.slice(0, 2), 16) % SHARDS;
const S = new Map();   // shard -> {data:{hash:{d,t}}, sha, dirty, loaded, loading:[]}
let codes = 0;
function norm(c) { return String(c || '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, ''); }
function gh(method, p, body, cb) {
  const data = body ? JSON.stringify(body) : null;
  const req = (MOCK ? http : https).request({ host: MOCK ? MOCK.split(':')[0] : 'api.github.com', port: MOCK ? +MOCK.split(':')[1] : 443, path: '/repos/' + REPO + '/contents/' + p + (method === 'GET' ? '?ref=' + BRANCH : ''), method, ...(MOCK ? {} : { family: 4 }),
    headers: { 'Authorization': 'Bearer ' + TOKEN, 'User-Agent': 'gp-3d-schulspiel', 'Accept': 'application/vnd.github+json', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, r => {
    let b = ''; r.on('data', d => b += d); r.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) {} cb(r.statusCode, j); }); });
  req.on('error', () => cb(0, null)); req.setTimeout(15000, () => req.destroy()); if (data) req.write(data); req.end();
}
function shard(i, cb) {
  let s = S.get(i); if (s && s.loaded) return cb(s);
  if (!s) { s = { data: {}, sha: null, dirty: false, loaded: false, loading: [] }; S.set(i, s); }
  s.loading.push(cb); if (s.loading.length > 1) return;
  const done = () => { s.loaded = true; const L = s.loading; s.loading = []; L.forEach(f => f(s)); };
  if (!ON) return done();
  gh('GET', 'saves/' + i + '.json', null, (st, j) => {
    if (st === 200 && j && j.content) { try { s.data = JSON.parse(Buffer.from(j.content, 'base64').toString('utf8')); s.sha = j.sha; codes += Object.keys(s.data).length; } catch (e) {} }
    else if (st !== 404) { s.loading.forEach(f => f(null)); s.loading = []; return; }   // GitHub gerade nicht erreichbar: nicht überschreiben
    done(); });
}
// only game progress: numbers, true/false, short ids; free text (e.g. the nickname) is dropped
function clean(v, depth) {
  if (depth > 6) return undefined;
  if (typeof v === 'number') return isFinite(v) ? Math.round(v * 1000) / 1000 : 0;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return /^[A-Za-z0-9_\-.:]{0,32}$/.test(v) ? v : undefined;
  if (Array.isArray(v)) return v.slice(0, 600).map(x => clean(x, depth + 1)).filter(x => x !== undefined);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v).slice(0, 200)) { if (k === 'name' || k === 'nick' || k === 'nm' || !/^[A-Za-z0-9_\-]{1,32}$/.test(k)) continue; const c = clean(v[k], depth + 1); if (c !== undefined) o[k] = c; } return o; }
  return undefined;
}
function flush(force) {
  if (!ON) return;
  for (const [i, s] of S) { if (!s.dirty || s.busy) continue; const now = Date.now();
    for (const h of Object.keys(s.data)) if (now - s.data[h].t > KEEP) { delete s.data[h]; codes--; }
    s.dirty = false; s.busy = true;
    gh('PUT', 'saves/' + i + '.json', { message: 'Spielstände ' + i, branch: BRANCH, content: Buffer.from(JSON.stringify(s.data, (k, v) => k === 'o' ? undefined : v)).toString('base64'), ...(s.sha ? { sha: s.sha } : {}) }, (st, j) => {
      s.busy = false; if ((st === 200 || st === 201) && j && j.content) s.sha = j.content.sha;
      else { s.dirty = true; if (st === 409 || st === 422) { s.loaded = false; } } }); }
}
setInterval(flush, +process.env.CLOUD_FLUSH_MS || 60000).unref();
// brute-force brake: failed lookups per address (schools share one address, so the limit is generous)
const fails = new Map(); setInterval(() => fails.clear(), 600000).unref();
let sidNew = '';
function newCode(cb, tries) {
  if (codes >= MAX_CODES) return cb(null);
  const r = crypto.randomBytes(4), c = WORDS[r[0] % WORDS.length] + '-' + WORDS[r[1] % WORDS.length] + '-' + (100 + (r.readUInt16BE(2) % 900)), h = hash(c);
  shard(shardOf(h), s => { if (!s) return cb(null); if (s.data[h]) return (tries || 0) < 5 ? newCode(cb, (tries || 0) + 1) : cb(null); s.data[h] = { d: {}, t: Date.now(), o: (sidNew || undefined) }; s.dirty = true; codes++; cb(c); });
}
function json(res, code, o) { res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); }
function handle(req, res, url) {
  if (!url.startsWith('/cloud/')) return false;
  if (req.method === 'OPTIONS') { json(res, 204, {}); return true; }
  const q = new URLSearchParams((req.url.split('?')[1]) || ''), ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if ((fails.get(ip) || 0) > 40) { json(res, 429, { error: 'Zu viele falsche Codes – bitte 10 Minuten warten.' }); return true; }
  if (url === '/cloud/new' && req.method === 'POST') { sidNew = /^[a-z0-9]{8,20}$/.test(q.get('sid') || '') ? q.get('sid') : ''; newCode(c => c ? json(res, 200, { code: c, persist: ON }) : json(res, 503, { error: 'Gerade nicht möglich.' })); return true; }
  const c = norm(q.get('c')), h = hash(c);
  if (!/^[A-Z]+-[A-Z]+-\d{3}$/.test(c)) { fails.set(ip, (fails.get(ip) || 0) + 1); json(res, 400, { error: 'Code-Format: WORT-WORT-123' }); return true; }
  shard(shardOf(h), s => {
    if (!s) return json(res, 503, { error: 'Speicher gerade nicht erreichbar.' });
    const e = s.data[h]; if (!e) { fails.set(ip, (fails.get(ip) || 0) + 1); return json(res, 404, { error: 'Diesen Code gibt es nicht.' }); }
    if (url === '/cloud/load' && req.method === 'GET') { e.t = Date.now(); const sid = q.get('sid'); if (sid && /^[a-z0-9]{8,20}$/.test(sid)) e.o = sid; return json(res, 200, { data: e.d, persist: ON }); }   // das Gerät, das zuletzt lädt, darf sichern (o wird nicht ins Repo geschrieben)
    if (url === '/cloud/save' && req.method === 'POST') {
      let b = '', big = false; req.on('data', d => { b += d; if (b.length > MAX_BYTES) { big = true; req.destroy(); } });
      req.on('end', () => { if (big) return; let d; try { d = clean(JSON.parse(b), 0); } catch (x) { return json(res, 400, { error: 'Ungültig' }); }
        if (e.o && q.get('sid') !== e.o) return json(res, 409, { error: 'Dieser Code ist jetzt auf einem anderen Gerät aktiv.' });
        e.d = d || {}; e.t = Date.now(); s.dirty = true; json(res, 200, { ok: true, persist: ON }); });
      return; }
    json(res, 404, { error: 'Unbekannt' }); });
  return true;
}
function shutdown() { flush(true); }
// kleine Zusatzdatei im selben privaten Repo (z. B. Datenverkehr des Monats) – nur Zahlen
let metaSha = {};
function metaGet(name, cb) { if (!ON) return cb(null); gh('GET', 'meta/' + name + '.json', null, (st, j) => {
  if (st === 200 && j && j.content) { metaSha[name] = j.sha; try { return cb(JSON.parse(Buffer.from(j.content, 'base64').toString('utf8'))); } catch (e) {} } cb(null); }); }
function metaPut(name, obj, cb) { if (!ON) return cb && cb(false); gh('PUT', 'meta/' + name + '.json', { message: 'meta ' + name, branch: BRANCH, content: Buffer.from(JSON.stringify(obj)).toString('base64'), ...(metaSha[name] ? { sha: metaSha[name] } : {}) }, (st, j) => {
  if ((st === 200 || st === 201) && j && j.content) { metaSha[name] = j.content.sha; return cb && cb(true); }
  if (st === 409 || st === 422) metaSha[name] = null; cb && cb(false); }); }
module.exports = { handle, shutdown, ON, metaGet, metaPut };
