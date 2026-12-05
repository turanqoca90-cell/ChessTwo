// Chess 2 server. No extra packages needed. Rooms live in memory.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const rooms = new Map();
const TIMES = [0, 1, 3, 5, 10, 30], BONUS = [0, 2, 5, 10], MODS = ['jump', 'super', 'portal', 'boom', 'double', 'zebra', 'ghost', 'ice', 'fog', 'swap', 'evolve', 'random', 'loot', 'plus', 'castle'];

function tick(r) {
  const now = Date.now();
  if (r.time && r.moves.length && !r.over && !r.flag) {
    const side = r.moves.length % 2 ? 'b' : 'w';
    r.T[side] = Math.max(0, r.T[side] - (now - r.mark));
    if (!r.T[side]) r.flag = side;
  }
  r.mark = now;
}
const view = r => ({ seed: r.seed, time: r.time, inc: r.inc, mods: r.mods, moves: r.moves, T: r.T, flag: r.flag, over: r.over, joined: !!r.tokens.b });
function broadcast(r) {
  tick(r);
  const msg = `data: ${JSON.stringify(view(r))}\n\n`;
  for (const res of r.clients) res.write(msg);
}
setInterval(() => {
  for (const [code, r] of rooms) {
    const before = r.flag; tick(r);
    if (r.flag !== before) broadcast(r);
    if (Date.now() - r.used > 6 * 3600e3) { r.clients.forEach(c => c.end()); rooms.delete(code); }
  }
}, 500);
setInterval(() => rooms.forEach(r => r.clients.forEach(c => c.write(': keep-alive\n\n'))), 20000);

const send = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
const token = () => crypto.randomBytes(16).toString('hex');
const colorOf = (r, t) => t && r.tokens.w === t ? 'w' : t && r.tokens.b === t ? 'b' : null;

function handle(url, body, res) {
  if (url === '/api/create') {
    if (rooms.size >= 500) return send(res, 503, { error: 'The server is full. Try again later.' });
    const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    let code;
    do code = Array.from({ length: 4 }, () => letters[crypto.randomInt(letters.length)]).join(''); while (rooms.has(code));
    const time = TIMES.includes(body.time) ? body.time * 60000 : 0;
    const r = { seed: crypto.randomInt(1e9), time, inc: BONUS.includes(body.inc) ? body.inc * 1000 : 0, mods: Object.fromEntries(MODS.map(m => [m, !!(body.mods && body.mods[m])])),
      moves: [], T: { w: time, b: time }, mark: Date.now(), used: Date.now(), flag: null, over: false, tokens: { w: token(), b: null }, clients: new Set() };
    rooms.set(code, r);
    return send(res, 200, { code, token: r.tokens.w, color: 'w' });
  }
  const r = rooms.get(String(body.code || '').toUpperCase());
  if (!r) return send(res, 404, { error: 'No room with that code. It may have expired.' });
  r.used = Date.now();
  if (url === '/api/state') return send(res, 200, view(r));
  if (url === '/api/join') {
    if (r.tokens.b) return send(res, 409, { error: 'That room already has two players.' });
    r.tokens.b = token(); broadcast(r);
    return send(res, 200, { code: String(body.code).toUpperCase(), token: r.tokens.b, color: 'b' });
  }
  if (url === '/api/move') {
    tick(r);
    const side = colorOf(r, body.token), turn = r.moves.length % 2 ? 'b' : 'w';
    const square = n => Number.isInteger(n) && n >= 0 && n < 100;
    if (!side || side !== turn || !r.tokens.b || r.flag || r.over || body.number !== r.moves.length || !square(body.from) || !square(body.to))
      return send(res, 409, { error: 'Move not accepted.', state: view(r) });
    r.moves.push({ from: body.from, to: body.to, swap: !!body.swap, promo: ['q', 'r', 'b', 'n'].includes(body.promo) ? body.promo : 'q' });
    if (r.time) r.T[side] += r.inc;
    r.over = !!body.over; broadcast(r);
    return send(res, 200, {});
  }
  send(res, 404, { error: 'Not found.' });
}

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'GET' && u.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
  }
  if (u.pathname === '/api/ping') return send(res, 200, { chess2: true });
  if (u.pathname === '/api/events') {
    const r = rooms.get(u.searchParams.get('code'));
    if (!r || !colorOf(r, u.searchParams.get('token'))) return send(res, 404, { error: 'Room not found.' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    r.clients.add(res); r.used = Date.now(); tick(r);
    res.write(`data: ${JSON.stringify(view(r))}\n\n`);
    return req.on('close', () => r.clients.delete(res));
  }
  if (req.method !== 'POST') return send(res, 404, { error: 'Not found.' });
  let raw = '';
  req.on('data', d => { raw += d; if (raw.length > 2000) req.destroy(); });
  req.on('end', () => { let body; try { body = JSON.parse(raw) || {}; } catch { return send(res, 400, { error: 'Bad request.' }); } handle(u.pathname, body, res); });
}).listen(process.env.PORT || 3000, () => console.log('Chess 2 is running'));
