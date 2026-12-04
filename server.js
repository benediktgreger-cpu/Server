// Mehrspieler-Server für "Gymnasium Putzbrunn – Open World"
// Start:  npm install  &&  npm start      (Port über Umgebungsvariable PORT, Standard 3000)
// Liefert index.html aus und verteilt die Positionen aller Spieler über WebSocket (/ws).
// Mehrspieler: nichts gespeichert, nur Spitzname/Farbe/Position im Arbeitsspeicher.
// Spielstand-Codes (cloud.js): nur Spielfortschritt ohne Namen, optional dauerhaft in einem privaten GitHub-Repo (GH_TOKEN, GH_REPO).
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const cloud = require('./cloud');
const chesslb = require('./chesslb');   // Schach-Bestenliste (Spitzname + Wertungszahl, Namensfilter)

const PORT = process.env.PORT || 3000;

// ---- Punkte-Protokoll (nur Arbeitsspeicher, 48 h, nur für Lehrkräfte mit Code): größere Punktsprünge mit Ort,
// damit sich Schummeln oder Punkte-Farmen nachvollziehen lässt. Wird nirgends gespeichert.
// Lehrkraft kann den Spielstand eines Spielers (nach Spitzname) zurücksetzen: beim nächsten Verbinden schickt der Server
// {t:'x', m:1|2, k} – m=1: Punkte & Geld auf 0, m=2: ganzer Spielstand. Liste im privaten Repo (meta/reset.json), 30 Tage gültig.
let RESET = {}, resetDirty = false;
const resetKey = n => String(n || '').toLowerCase().replace(/\s+/g, ' ').trim();
function resetFor(n) { const e = RESET[resetKey(n)]; return e && Date.now() - e.k < 30 * 864e5 ? e : null; }
const SLOG = new Map();   // name -> {ev:[[t,d,s,x,z,f]], first, last, t0}
function slogAdd(name, ev) { let L = SLOG.get(name); if (!L) { L = { ev: [], first: ev[2] - ev[1], t0: ev[0] }; SLOG.set(name, L); } L.ev.push(ev); if (L.ev.length > 400) L.ev.splice(0, L.ev.length - 400); L.last = ev[2]; L.t = ev[0]; }
setInterval(() => { const lim = Date.now() - 48 * 3600e3; for (const [k, L] of SLOG) { L.ev = L.ev.filter(e => e[0] > lim); if (!L.ev.length) SLOG.delete(k); } }, 600000).unref();

// ---- Kostenbremse: Datenverkehr pro Kalendermonat (UTC) zählen. Ab LIMIT wird der Mehrspieler-Modus bis Monatsende
// abgeschaltet (Spielcodes und Seite laufen weiter). Render-Freikontingent: 5 GB/Monat. Zähler liegt im privaten Repo (meta/traffic.json).
const LIMIT = (+process.env.TRAFFIC_LIMIT_GB || 4) * 1e9;
const monthKey = () => new Date().toISOString().slice(0, 7);
const T = { m: monthKey(), b: 0, ready: false, dirty: false };
function addBytes(n) { if (n > 0) { if (T.m !== monthKey()) { T.m = monthKey(); T.b = 0; } T.b += n; T.dirty = true; } }
const overLimit = () => T.m === monthKey() && T.b >= LIMIT;
const MAX_PLAYERS = 60;
const zlib = require('zlib');
const html = fs.readFileSync(path.join(__dirname, 'index.html'));
const htmlGz = zlib.gzipSync(html, { level: 9 });   // spart ~75 % Datenverkehr beim Laden
const etag = '"' + require('crypto').createHash('sha1').update(html).digest('hex').slice(0, 16) + '"';

// Live-Wetter für Putzbrunn (Open-Meteo, ohne Schlüssel). Alle 10 Minuten neu, für alle Spieler gemeinsam –
// die Geräte der Schüler fragen nur diesen Server, nicht den Wetterdienst.
const https = require('https');
let wxCache = null, wxTime = 0, wxErr = '';
function getJSON(url, cb) {   // IPv4 erzwingen (Render: ausgehendes IPv6 oft nicht verfügbar)
  const req = https.get(url, { family: 4, headers: { 'User-Agent': 'gp-3d-schulspiel', 'Accept': 'application/json' } }, r => {
    let b = ''; r.on('data', d => b += d);
    r.on('end', () => { if (r.statusCode !== 200) return cb(new Error('HTTP ' + r.statusCode)); try { cb(null, JSON.parse(b)); } catch (e) { cb(e); } });
  });
  req.on('error', e => cb(e)); req.setTimeout(8000, () => req.destroy(new Error('Timeout')));
}
// Bright Sky (Daten des Deutschen Wetterdienstes): Symbol -> WMO-ähnlicher Code
const BSKY = { 'clear-day': 0, 'clear-night': 0, 'partly-cloudy-day': 2, 'partly-cloudy-night': 2, cloudy: 3, fog: 45, wind: 3, rain: 61, sleet: 66, snow: 71, hail: 96, thunderstorm: 95 };
function getWeather(cb) {
  if (process.env.WX_MOCK) return cb(JSON.parse(process.env.WX_MOCK));
  if (wxCache && Date.now() - wxTime < 600000) return cb(wxCache);
  getJSON('https://api.open-meteo.com/v1/forecast?latitude=48.0753&longitude=11.7181&current=temperature_2m,weather_code,cloud_cover,wind_speed_10m,is_day&timezone=Europe%2FBerlin', (e, d) => {
    if (!e && d && d.current) { const c = d.current; wxCache = { temp: c.temperature_2m, code: c.weather_code, cloud: c.cloud_cover, wind: c.wind_speed_10m, day: c.is_day, time: c.time, src: 'open-meteo' }; wxTime = Date.now(); wxErr = ''; return cb(wxCache); }
    const e1 = e ? e.message : 'keine Daten';
    getJSON('https://api.brightsky.dev/current_weather?lat=48.0753&lon=11.7181', (e2, d2) => {
      if (!e2 && d2 && d2.weather) { const w = d2.weather; wxCache = { temp: w.temperature, code: BSKY[w.icon] !== undefined ? BSKY[w.icon] : 3, cloud: w.cloud_cover, wind: w.wind_speed_10, time: w.timestamp, src: 'brightsky' }; wxTime = Date.now(); wxErr = ''; return cb(wxCache); }
      wxErr = 'open-meteo: ' + e1 + ' | brightsky: ' + (e2 ? e2.message : 'keine Daten'); cb(wxCache);
    });
  });
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (cloud.handle(req, res, url)) return;
  if (chesslb.handle(req, res, url)) return;
  if (url === '/admin/reset') {
    const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
    if (req.method === 'OPTIONS') return send(204, {});
    let b = ''; req.on('data', d => { b += d; if (b.length > 500) req.destroy(); }); req.on('end', () => { let d = null; try { d = JSON.parse(b); } catch (e) {}
      if (!d || !chesslb.teachOk(d.code)) return send(403, { error: 'Code falsch' });
      const k = resetKey(d.name); if (k.length < 2) return send(400, { error: 'Name fehlt' });
      if (d.undo) { delete RESET[k]; resetDirty = true; return send(200, { ok: true, undo: true }); }
      const e = { m: d.mode === 2 ? 2 : 1, k: Date.now() }; RESET[k] = e; resetDirty = true;
      let live = 0; for (const p of players.values()) if (p.state && resetKey(p.state.n) === k && p.ws.readyState === 1) { p.ws.send(JSON.stringify({ t: 'x', m: e.m, k: e.k })); live++; }
      send(200, { ok: true, live }); }); return;
  }
  if (url === '/admin/scorelog') {
    const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
    if (req.method === 'OPTIONS') return send(204, {});
    let b = ''; req.on('data', d => { b += d; if (b.length > 500) req.destroy(); }); req.on('end', () => { let d = null; try { d = JSON.parse(b); } catch (e) {}
      if (!d || !chesslb.teachOk(d.code)) return send(403, { error: 'Code falsch' });
      const q = String(d.name || '').toLowerCase().trim();
      if (!q) return send(200, { list: [...SLOG.entries()].map(([n, L]) => ({ n, first: L.first, last: L.last, t0: L.t0, t: L.t, big: L.ev.filter(e => e[1] >= 300 || e[1] < 0).length })).sort((a, b) => b.last - a.last).slice(0, 60) });
      const hit = [...SLOG.entries()].filter(([n]) => n.toLowerCase().includes(q)).slice(0, 3).map(([n, L]) => ({ n, first: L.first, last: L.last, ev: L.ev.slice(-250) }));
      send(200, { hit }); }); return;
  }
  if (url === '/' || url === '/index.html') {
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag }); res.end(); return; }
    const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ETag: etag, Vary: 'Accept-Encoding', ...(gz ? { 'Content-Encoding': 'gzip' } : {}) });
    addBytes((gz ? htmlGz : html).length); res.end(gz ? htmlGz : html);
  } else if (url === '/favicon.ico') {
    res.writeHead(204); res.end();
  } else if (url === '/weather') {
    getWeather(w => { res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'max-age=300' }); res.end(JSON.stringify(w || { error: wxErr || 'noch keine Daten' })); });
  } else if (url === '/stats') {   // nur Zahlen: Spieler online, Datenverkehr dieses Monats
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ online: [...players.values()].filter(p => p.state).length, gb: Math.round(T.b / 1e7) / 100, limitGb: LIMIT / 1e9, paused: overLimit() }));
  } else if (url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok');
  } else { res.writeHead(404); res.end('Not found'); }
});

// Datenverkehr sparen (Render-Freikontingent): WebSocket-Kompression
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024,
  perMessageDeflate: { zlibDeflateOptions: { level: 6, memLevel: 7 }, serverMaxWindowBits: 13, clientMaxWindowBits: 13, threshold: 128, concurrencyLimit: 10 } });
const players = new Map();   // id -> {ws, state, n, t}
let nextId = 1;
const TEAMF = { k:[0,999999], lf:[0,1], lc:[0,99], tq:[0,999999], tp:[0,999999], md:[0,1], qm:[0,40], qs:[0,255], px:[-500,500], pz:[-500,500], pf:[0,9], ps:[0,255], tk:[0,9999], tr:[0,2], ts:[0,255], td:[0,255], sw:[0,2], mu:[0,5], xm:[0,1], sc:[0,1], js:[0,1], fl:[0,1], lg:[0,5], tt:[0,3], cr:[0,1], ag:[0,1], gl:[0,1], bs:[0,1], cs:[0,9], cg:[0,999999], cv:[0,999], cm:[0,262143], ct:[0,99999], cmd:[0,9], ce:[0,3500], cc:[0,4] };
const num = (v, lo, hi) => (typeof v === 'number' && isFinite(v) ? Math.max(lo, Math.min(hi, v)) : null);

wss.on('connection', ws => {
  if (overLimit()) { ws.close(4001, 'limit'); return; }
  if (players.size >= MAX_PLAYERS) { ws.close(1013, 'voll'); return; }
  const id = String(nextId++);
  const p = { ws, state: null, js: '', cjs: '', sentC: new Map(), sentO: new Map(), pv: 0, n: 0, t: Date.now(), sent: new Map(), tick: 0, bw: 0 };
  players.set(id, p);
  ws.on('message', data => {
    const now = Date.now();
    if (now - p.t > 1000) { p.t = now; p.n = 0; }
    if (++p.n > 30) return;                       // Rate-Limit: 30 Nachrichten/Sekunde
    let m; try { m = JSON.parse(data.toString()); } catch (e) { return; }
    if (!m || m.t !== 'p' || !m.d || typeof m.d !== 'object') return;
    const d = m.d, x = num(d.x, -500, 500), z = num(d.z, -500, 500), f = num(d.f, 0, 9), r = num(d.r, -10, 10);
    if (x === null || z === null || f === null || r === null) return;
    const r1 = v => Math.round(v * 10) / 10;
    const st = { n: String(d.n || 'Gast').slice(0, 14), x: r1(x), z: r1(z), r: Math.round(r * 100) / 100 };
    const put = (k, v) => { if (v) st[k] = v; };   // Nullwerte weglassen (Client setzt 0)
    put('c', Math.round(num(d.c, 0, 31) || 0)); put('y', r1(num(d.y, -5, 60) || 0)); put('f', Math.round(f)); put('s', Math.round(num(d.s, 0, 99999) || 0));
    put('m', d.m === 2 ? 2 : d.m ? 1 : 0); put('w', d.w ? 1 : 0); put('j', r1(num(d.j, 0, 12) || 0));
    // Team-Felder: ausschließlich Zahlen (kein freier Text, kein Chat)
    for (const k in TEAMF) { const v = num(d[k], TEAMF[k][0], TEAMF[k][1]); if (v !== null) put(k, k === 'px' || k === 'pz' ? r1(v) : Math.round(v)); }
    if (p.rn !== st.n) { p.rn = st.n; const e = resetFor(st.n); if (e && ws.readyState === 1) ws.send(JSON.stringify({ t: 'x', m: e.m, k: e.k })); }
    if (st.n !== 'Gast') { const sc = st.s || 0; if (p.ls === undefined || p.ln !== st.n) slogAdd(st.n, [Date.now(), 0, sc, st.x, st.z, st.f || 0, 1]);
      else if (Math.abs(sc - p.ls) >= 20) { slogAdd(st.n, [Date.now(), sc - p.ls, sc, st.x, st.z, st.f || 0, 0]); p.ls = sc; }
      if (p.ls === undefined || p.ln !== st.n) p.ls = sc; p.ln = st.n; }
    p.pv = d.pv === 2 ? 2 : 0;
    p.state = st; p.js = JSON.stringify(st);
    const { x: _x, z: _z, r: _r, y: _y, j: _j, m: _m, ...core } = st; p.cjs = JSON.stringify(core);   // alles außer Bewegung
  });
  const bye = () => { if (ws._socket) addBytes(ws._socket.bytesWritten - p.bw); players.delete(id); };
  ws.on('close', bye); ws.on('error', bye);
});

// Verteilen (alle 250 ms). Neue Clients (pv 2) bekommen nur die GEÄNDERTEN Felder je Mitspieler; Mitspieler auf anderem Stockwerk
// oder weiter als 40 m weg nur alle 2 s (Spielzüge wie Schach sofort); ein Vollbild nur beim Verbinden und dann jede Minute.
// Ältere Clients (ohne pv) bekommen weiter ganze Zustände.
let tick = 0;
let lastOnline = -1;
const MOVEK = { x: 1, z: 1, r: 1, y: 1, j: 1, m: 1, f: 1 };
setInterval(() => {
  tick++;
  for (const p of players.values()) { const sk = p.ws._socket; if (sk) { addBytes(sk.bytesWritten - p.bw); p.bw = sk.bytesWritten; } }
  if (overLimit()) { for (const p of players.values()) try { p.ws.close(4001, 'limit'); } catch (e) {} return; }
  let online = 0; for (const p of players.values()) if (p.state) online++;
  const oChanged = online !== lastOnline; lastOnline = online;
  for (const [id, p] of players) {
    if (p.ws.readyState !== 1 || p.ws.bufferedAmount > 64000) continue;
    p.tick++;
    const v2 = p.pv === 2, fullEvery = v2 ? 240 : 12;
    if (p.tick % fullEvery === 1) {   // Vollbild
      const parts = []; p.sent.clear(); p.sentO.clear();
      for (const [oid, o] of players) if (o.state) { parts.push(JSON.stringify(oid) + ':' + o.js); if (oid !== id) { p.sent.set(oid, o.js); p.sentC.set(oid, o.cjs); p.sentO.set(oid, o.state); } }
      p.ws.send('{"t":"s","id":' + JSON.stringify(id) + ',"o":' + online + ',"p":{' + parts.join(',') + '}}'); continue;
    }
    const me = p.state, parts = [], gone = [];
    for (const [oid, o] of players) {
      if (oid === id || !o.state || p.sent.get(oid) === o.js) continue;
      const dx = me ? Math.max(Math.abs(o.state.x - me.x), Math.abs(o.state.z - me.z)) : 0, other = me && (o.state.f || 0) !== (me.f || 0);
      const every = !me ? 1 : (other || dx > 40) ? 8 : dx > 18 ? 2 : 1;   // nah: 4×/s · mittel: 2×/s · weit/anderes Stockwerk: alle 2 s
      if (every > 1 && p.tick % every && p.sentC.get(oid) === o.cjs) continue;   // Spielzüge (Schach, Team) immer sofort
      if (v2) { const last = p.sentO.get(oid), st = o.state; let dj = '';
        if (!last) dj = o.js;
        else { const dd = {}; let any = false; for (const k in st) if (st[k] !== last[k]) { dd[k] = st[k]; any = true; } for (const k in last) if (!(k in st)) { dd[k] = 0; any = true; } if (!any) { p.sent.set(oid, o.js); continue; } dj = JSON.stringify(dd); }
        parts.push(JSON.stringify(oid) + ':' + dj); p.sentO.set(oid, st);
      } else parts.push(JSON.stringify(oid) + ':' + o.js);
      p.sent.set(oid, o.js); p.sentC.set(oid, o.cjs);
    }
    for (const oid of p.sent.keys()) if (!players.has(oid)) { gone.push(oid); p.sent.delete(oid); p.sentC.delete(oid); p.sentO.delete(oid); }
    if (parts.length || gone.length || oChanged) p.ws.send('{"t":"' + (v2 ? 'e' : 'd') + '"' + (oChanged ? ',"o":' + online : '') + ',"p":{' + parts.join(',') + '}' + (gone.length ? ',"g":' + JSON.stringify(gone) : '') + '}');
  }
}, 250);

chesslb.init(cloud);
cloud.metaGet('reset', d => { if (d && typeof d === 'object') RESET = Object.assign(d, RESET); });
setInterval(() => { if (!resetDirty) return; resetDirty = false; const now = Date.now(); for (const k of Object.keys(RESET)) if (now - RESET[k].k > 30 * 864e5) delete RESET[k]; cloud.metaPut('reset', RESET, ok => { if (!ok) resetDirty = true; }); }, 30000).unref();
cloud.metaGet('traffic', d => { if (d && d.m === T.m && typeof d.b === 'number') T.b += d.b; T.ready = true; });
if (!cloud.ON) T.ready = true;
setInterval(() => { if (!T.dirty || !T.ready) return; T.dirty = false; cloud.metaPut('traffic', { m: T.m, b: Math.round(T.b) }, ok => { if (!ok) T.dirty = true; }); }, 120000).unref();

server.listen(PORT, () => console.log('Spiel läuft auf Port ' + PORT + (cloud.ON ? ' · Spielstände: GitHub' : ' · Spielstände: nur Arbeitsspeicher')));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { cloud.shutdown(); chesslb.shutdown(); if (resetDirty) cloud.metaPut('reset', RESET); if (T.dirty && T.ready) cloud.metaPut('traffic', { m: T.m, b: Math.round(T.b) }); setTimeout(() => process.exit(0), 4000); });
