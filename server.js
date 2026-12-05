const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const WIKI_API = 'https://ja.wikipedia.org/w/api.php';
const COLORS = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12', '#9b59b6', '#1abc9c', '#e67e22', '#e84393'];
const MAX_PLAYERS = 8;
const TIME_LIMIT_MS = 20 * 60 * 1000;

const POOL = ['日本', '東京', '猫', '寿司', '富士山', '織田信長', '地球', '太陽', 'サッカー', '音楽',
  'インターネット', 'コーヒー', '相撲', 'アルベルト・アインシュタイン', 'パブロ・ピカソ', 'ドイツ',
  'ペンギン', 'ラーメン', 'ビートルズ', '宇宙', 'ピアノ', 'オリンピック', 'アニメ', 'チョコレート',
  '恐竜', '月', '水', '鉄道', '徳川家康', '第二次世界大戦'];

// ---------- HTTP (静的配信 + ヘルスチェック) ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }
  const full = path.normalize(path.join(PUBLIC_DIR, url === '/' ? '/index.html' : url));
  if (!full.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(full, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(data);
  });
});

// ---------- Wikipedia ----------
async function resolveTitle(title) {
  const url = `${WIKI_API}?action=query&titles=${encodeURIComponent(title)}&redirects=1&format=json&formatversion=2`;
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'wikipedia-golf/1.0' },
      signal: AbortSignal.timeout(8000),
    });
    const j = await r.json();
    const p = j.query && j.query.pages && j.query.pages[0];
    if (!p || p.missing || p.invalid || p.ns !== 0) return null;
    return p.title;
  } catch {
    return null;
  }
}

// ---------- ルーム管理 ----------
const rooms = new Map();
let nextId = 1;

function getRoom(code) {
  let room = rooms.get(code);
  if (!room) {
    room = { code, players: new Map(), host: null, phase: 'lobby', start: '', target: '',
      startedAt: 0, timer: null, starting: false };
    rooms.set(code, room);
  }
  return room;
}

function broadcast(room) {
  const msg = JSON.stringify({
    type: 'state',
    code: room.code,
    phase: room.phase,
    host: room.host,
    start: room.start,
    target: room.target,
    startedAt: room.startedAt,
    now: Date.now(),
    players: [...room.players.values()].map((p) => ({
      id: p.id, name: p.name, color: p.color, current: p.current,
      clicks: p.clicks, path: p.path, finishedAt: p.finishedAt,
    })),
  });
  for (const p of room.players.values()) {
    if (p.ws.readyState === 1) p.ws.send(msg);
  }
}

function endRound(room) {
  if (room.phase !== 'playing') return;
  clearTimeout(room.timer);
  room.phase = 'done';
}

function checkDone(room) {
  if (room.phase !== 'playing') return;
  const all = [...room.players.values()];
  if (all.length === 0 || all.every((p) => p.finishedAt !== null)) endRound(room);
}

async function startRound(room, startIn, targetIn) {
  if (room.starting) return;
  room.starting = true;
  try {
    let s = String(startIn || '').trim().slice(0, 200);
    let t = String(targetIn || '').trim().slice(0, 200);
    if (!s || !t) {
      const pool = POOL.slice().sort(() => Math.random() - 0.5);
      if (!s) s = pool.find((x) => x !== t);
      if (!t) t = pool.find((x) => x !== s);
    }
    const [rs, rt] = await Promise.all([resolveTitle(s), resolveTitle(t)]);
    const err = !rs ? `記事が見つかりません: ${s}` : !rt ? `記事が見つかりません: ${t}`
      : rs === rt ? 'スタートとゴールが同じ記事です' : null;
    if (err) {
      const host = room.players.get(room.host);
      if (host && host.ws.readyState === 1) host.ws.send(JSON.stringify({ type: 'error', message: err }));
      return;
    }
    if (room.phase === 'playing' || room.players.size === 0) return;
    room.phase = 'playing';
    room.start = rs;
    room.target = rt;
    room.startedAt = Date.now();
    for (const p of room.players.values()) {
      p.current = rs; p.clicks = 0; p.path = [rs]; p.finishedAt = null;
    }
    clearTimeout(room.timer);
    room.timer = setTimeout(() => { endRound(room); broadcast(room); }, TIME_LIMIT_MS);
    broadcast(room);
  } finally {
    room.starting = false;
  }
}

function leave(player) {
  const room = player.room;
  if (!room || !room.players.delete(player.id)) return;
  if (room.players.size === 0) {
    clearTimeout(room.timer);
    rooms.delete(room.code);
    return;
  }
  if (room.host === player.id) room.host = room.players.keys().next().value;
  checkDone(room);
  broadcast(room);
}

// ---------- WebSocket ----------
const wss = new WebSocketServer({ server, maxPayload: 2048 });

wss.on('connection', (ws) => {
  ws.isAlive = true;
  let player = null;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;

    if (!player) {
      if (msg.type !== 'join') return;
      const room = getRoom('MAIN');
      if (room.players.size >= MAX_PLAYERS) {
        return ws.send(JSON.stringify({ type: 'error', message: 'このルームは満員です' }));
      }
      const id = nextId++;
      player = {
        id, ws, room,
        name: String(msg.name || '').trim().slice(0, 12) || `player${id}`,
        color: COLORS[room.players.size % COLORS.length],
        current: room.phase === 'playing' ? room.start : '',
        clicks: 0,
        path: room.phase === 'playing' ? [room.start] : [],
        finishedAt: null,
      };
      room.players.set(id, player);
      if (!room.host) room.host = id;
      ws.send(JSON.stringify({ type: 'welcome', id }));
      return broadcast(room);
    }

    const room = player.room;
    if (msg.type === 'name' && typeof msg.name === 'string') {
      player.name = msg.name.trim().slice(0, 12) || player.name;
      broadcast(room);
    } else if (msg.type === 'start' && room.host === player.id && room.phase !== 'playing') {
      startRound(room, msg.start, msg.target);
    } else if (msg.type === 'again' && room.host === player.id && room.phase === 'done') {
      room.phase = 'lobby';
      broadcast(room);
    } else if (msg.type === 'nav' && room.phase === 'playing' && player.finishedAt === null) {
      const title = String(msg.title || '').slice(0, 255);
      if (!title || title === player.current) return;
      player.current = title;
      player.clicks++;
      if (player.path.length < 300) player.path.push(title);
      if (title === room.target) player.finishedAt = Date.now() - room.startedAt;
      checkDone(room);
      broadcast(room);
    }
  });

  ws.on('close', () => player && leave(player));
  ws.on('error', () => player && leave(player));
});

setInterval(() => {
  for (const c of wss.clients) {
    if (!c.isAlive) { c.terminate(); continue; }
    c.isAlive = false;
    c.ping();
  }
}, 25000);

server.listen(PORT, () => console.log(`listening on ${PORT}`));
