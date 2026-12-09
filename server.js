// Chess 2 server. No extra packages needed. Rooms live in memory.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const rooms = new Map();
const TIMES = [0, 1, 3, 5, 10, 30], BONUS = [0, 2, 5, 10];
const MODS = ['jump', 'super', 'portal', 'boom', 'double', 'zebra', 'ghost', 'ice', 'fog', 'swap', 'evolve', 'random', 'loot', 'plus', 'castle', 'titan', 'shrink', 'wipe', 'duo', 'ufo', 'mines', 'train', 'horse'];
const other = s => s === 'w' ? 'b' : 'w';

// Whose clock is running right now
function tick(r) {
  const now = Date.now();
  if (r.time && r.moves.length > (r.mods.mines ? 2 : 0) && !r.over && !r.flag && !r.result) {
    r.T[r.turn] = Math.max(0, r.T[r.turn] - (now - r.mark));
    if (!r.T[r.turn]) r.flag = r.turn;
  }
  r.mark = now;
}
const colorOf = (r, t) => t && r.tokens.w === t ? 'w' : t && r.tokens.b === t ? 'b' : null;
// What a player is told about the room. "color" is that player's own colour (it changes after a rematch).
const view = (r, color) => ({
  seed: r.seed, time: r.time, inc: r.inc, mods: r.mods, moves: r.moves, T: r.T, flag: r.flag, over: r.over,
  joined: !!r.tokens.b, result: r.result, draw: r.draw, rem: r.rem, round: r.round, color: color || null
});
function broadcast(r) {
  tick(r);
  for (const res of r.clients) res.write(`data: ${JSON.stringify(view(r, colorOf(r, res.tok)))}\n\n`);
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
const finished = r => r.over || r.flag || r.result;

function handle(url, body, res) {
  if (url === '/api/create') {
    if (rooms.size >= 500) return send(res, 503, { error: 'The server is full. Try again later.' });
    const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    let code;
    do code = Array.from({ length: 4 }, () => letters[crypto.randomInt(letters.length)]).join(''); while (rooms.has(code));
    const time = TIMES.includes(body.time) ? body.time * 60000 : 0;
    const r = { seed: crypto.randomInt(1e9), time, inc: BONUS.includes(body.inc) ? body.inc * 1000 : 0, mods: Object.fromEntries(MODS.map(m => [m, !!(body.mods && body.mods[m])])),
      moves: [], T: { w: time, b: time }, turn: 'w', placing: false, mark: Date.now(), used: Date.now(), flag: null, over: false, result: null, draw: null, rem: {}, round: 1,
      tokens: { w: token(), b: null }, clients: new Set() };
    rooms.set(code, r);
    return send(res, 200, { code, token: r.tokens.w, color: 'w' });
  }
  const r = rooms.get(String(body.code || '').toUpperCase());
  if (!r) return send(res, 404, { error: 'No room with that code. It may have expired.' });
  r.used = Date.now();
  if (url === '/api/state') return send(res, 200, view(r, colorOf(r, body.token)));
  if (url === '/api/join') {
    if (r.tokens.b) return send(res, 409, { error: 'That room already has two players.' });
    r.tokens.b = token(); broadcast(r);
    return send(res, 200, { code: String(body.code).toUpperCase(), token: r.tokens.b, color: 'b' });
  }
  const side = colorOf(r, body.token);
  if (!side) return send(res, 403, { error: 'You are not in this room.' });
  if (url === '/api/move') {
    tick(r);
    const square = n => Number.isInteger(n) && n >= 0 && n < 100;
    if (side !== r.turn || !r.tokens.b || finished(r) || body.number !== r.moves.length || !square(body.from) || !square(body.to))
      return send(res, 409, { error: 'Move not accepted.', state: view(r, side) });
    const pre = Array.isArray(body.pre) ? body.pre.filter(square).slice(0, 20) : [];
    r.moves.push({ from: body.from, to: body.to, swap: !!body.swap, place: !!body.place, mine: !!body.mine, pre, promo: ['q', 'r', 'b', 'n'].includes(body.promo) ? body.promo : 'q' });
    // Bonus time is not given for the extra "place your loot piece" step. A loot grab with "keep" lets the same player act again.
    if (r.time && !r.placing && r.moves.length > (r.mods.mines ? 2 : 0)) r.T[side] += r.inc;
    r.placing = !!body.keep;
    if (!body.keep) r.turn = other(side);
    r.draw = null;
    r.over = !!body.over; broadcast(r);
    return send(res, 200, {});
  }
  if (url === '/api/resign') {
    if (finished(r) || !r.tokens.b) return send(res, 409, { error: 'The game is not running.' });
    tick(r); r.result = { kind: 'resign', loser: side }; broadcast(r);
    return send(res, 200, {});
  }
  if (url === '/api/draw') {          // offer a draw, or accept the friend's offer
    if (finished(r) || !r.tokens.b || !r.moves.length) return send(res, 409, { error: 'The game is not running.' });
    tick(r);
    if (r.draw === other(side)) { r.result = { kind: 'draw' }; r.draw = null; } else r.draw = side;
    broadcast(r);
    return send(res, 200, {});
  }
  if (url === '/api/declinedraw') {
    if (r.draw === other(side)) { r.draw = null; broadcast(r); }
    return send(res, 200, {});
  }
  if (url === '/api/rematch') {       // when both ask, a new game starts and the colours swap
    if (!finished(r) || !r.tokens.b) return send(res, 409, { error: 'The game is not over.' });
    r.rem[side] = true;
    if (r.rem.w && r.rem.b) {
      [r.tokens.w, r.tokens.b] = [r.tokens.b, r.tokens.w];
      Object.assign(r, { seed: crypto.randomInt(1e9), moves: [], T: { w: r.time, b: r.time }, turn: 'w', placing: false, mark: Date.now(), flag: null, over: false, result: null, draw: null, rem: {}, round: r.round + 1 });
    }
    broadcast(r);
    return send(res, 200, {});
  }
  send(res, 404, { error: 'Not found.' });
}

const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="#262421"/><rect x="8" y="8" width="104" height="104" rx="26" fill="#769655"/><path d="M60 8H86Q112 8 112 34V60H60ZM8 60H60V112H34Q8 112 8 86Z" fill="#edefd3"/><g fill="#fff" stroke="#262421" stroke-width="4" stroke-linejoin="round"><path d="M22 92C24 78 36 76 37 62H49C50 76 62 78 64 92Z"/><circle cx="43" cy="48" r="15"/><rect x="18" y="90" width="50" height="13" rx="6"/></g><text x="87" y="100" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="900" font-size="62" fill="#f4f27a" stroke="#262421" stroke-width="6" paint-order="stroke">2</text></svg>';
const MANIFEST = { name: 'Chess 2', short_name: 'Chess 2', start_url: '/', display: 'standalone', background_color: '#262421', theme_color: '#262421', icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }] };

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'GET' && u.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
  }
  if (req.method === 'GET' && u.pathname === '/manifest.json') { res.writeHead(200, { 'Content-Type': 'application/manifest+json' }); return res.end(JSON.stringify(MANIFEST)); }
  if (req.method === 'GET' && u.pathname === '/icon.svg') { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); return res.end(ICON); }
  const PICS = { '/nurl.webp': 'nurl.webp', '/timu.webp': 'timu.webp' };   // piece pictures uploaded next to index.html
  if (req.method === 'GET' && PICS[u.pathname]) {
    return fs.readFile(path.join(__dirname, PICS[u.pathname]), (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=86400' });
      res.end(data);
    });
  }
  if (u.pathname === '/api/ping') return send(res, 200, { chess2: true });
  if (u.pathname === '/api/events') {
    const r = rooms.get(u.searchParams.get('code'));
    const tok = u.searchParams.get('token');
    if (!r || !colorOf(r, tok)) return send(res, 404, { error: 'Room not found.' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    res.tok = tok; r.clients.add(res); r.used = Date.now(); tick(r);
    res.write(`data: ${JSON.stringify(view(r, colorOf(r, tok)))}\n\n`);
    return req.on('close', () => r.clients.delete(res));
  }
  if (req.method !== 'POST') return send(res, 404, { error: 'Not found.' });
  let raw = '';
  req.on('data', d => { raw += d; if (raw.length > 4000) req.destroy(); });
  req.on('end', () => { let body; try { body = JSON.parse(raw) || {}; } catch { return send(res, 400, { error: 'Bad request.' }); } handle(u.pathname, body, res); });
}).listen(process.env.PORT || 3000, () => console.log('Chess 2 is running'));
