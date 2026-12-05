const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const virus = require('./virus');
const quiz = require('./quiz');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const WIKI_API = 'https://ja.wikipedia.org/w/api.php';
const COLORS = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12', '#9b59b6', '#1abc9c', '#e67e22', '#e84393'];
const MAX_PLAYERS = 8;
const TIME_LIMIT_MS = 5 * 60 * 1000; // 5分で自動集計
const RESULT_MS = 20 * 1000;         // 結果表示後、自動で次のラウンドへ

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

// ---------- ルーム（1つだけ） ----------
let room = null;
let nextId = 1;

function newRoom() {
  return { players: new Map(), phase: 'lobby', start: '', target: '', startedAt: 0, nextAt: 0,
    timer: null, nextTimer: null, starting: false, closed: false };
}

function broadcast() {
  const msg = JSON.stringify({
    type: 'state',
    phase: room.phase,
    start: room.start,
    target: room.target,
    startedAt: room.startedAt,
    nextAt: room.nextAt,
    limit: TIME_LIMIT_MS,
    now: Date.now(),
    players: [...room.players.values()].map((p) => ({
      id: p.id, name: p.name, color: p.color, current: p.current,
      clicks: p.clicks, path: p.path, finishedAt: p.finishedAt, scroll: p.scroll,
    })),
  });
  for (const p of room.players.values()) {
    if (p.ws.readyState === 1) p.ws.send(msg);
  }
}

function endRound() {
  if (room.phase !== 'playing') return;
  clearTimeout(room.timer);
  room.phase = 'done';
  room.nextAt = Date.now() + RESULT_MS;
  const r = room;
  r.nextTimer = setTimeout(() => startRound(r), RESULT_MS);
}

function checkDone() {
  if (room.phase !== 'playing') return;
  const all = [...room.players.values()];
  if (all.length > 0 && all.every((p) => p.finishedAt !== null)) endRound();
}

async function pickPair() {
  for (let i = 0; i < 5; i++) {
    const [s, t] = POOL.slice().sort(() => Math.random() - 0.5);
    const [rs, rt] = await Promise.all([resolveTitle(s), resolveTitle(t)]);
    if (rs && rt && rs !== rt) return [rs, rt];
  }
  return null;
}

async function startRound(r) {
  if (r.closed || r.starting || r.phase === 'playing') return;
  clearTimeout(r.nextTimer);
  r.starting = true;
  r.phase = 'lobby';
  r.nextAt = 0;
  broadcast();
  const pair = await pickPair();
  r.starting = false;
  if (r.closed) return;
  if (!pair) { // Wikipedia に繋がらない場合は少し待って再試行
    r.nextTimer = setTimeout(() => startRound(r), 5000);
    return;
  }
  [r.start, r.target] = pair;
  r.phase = 'playing';
  r.startedAt = Date.now();
  for (const p of r.players.values()) {
    p.current = r.start; p.clicks = 0; p.path = [r.start]; p.finishedAt = null; p.scroll = 0;
  }
  r.timer = setTimeout(() => { endRound(); broadcast(); }, TIME_LIMIT_MS);
  broadcast();
}

function leave(player) {
  if (!room || !room.players.delete(player.id)) return;
  if (room.players.size === 0) {
    clearTimeout(room.timer);
    clearTimeout(room.nextTimer);
    room.closed = true;
    room = null;
    return;
  }
  checkDone();
  broadcast();
}

// ---------- WebSocket ----------
const wss = new WebSocketServer({ noServer: true, maxPayload: 2048 });
const virusWss = new WebSocketServer({ noServer: true, maxPayload: 512 });
virus.attach(virusWss);
const quizWss = new WebSocketServer({ noServer: true, maxPayload: 512 });
quiz.attach(quizWss);
server.on('upgrade', (req, socket, head) => {
  const p = req.url.split('?')[0];
  const target = p === '/virus' ? virusWss : p === '/quiz' ? quizWss : wss;
  target.handleUpgrade(req, socket, head, (ws) => target.emit('connection', ws, req));
});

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
      if (!room) room = newRoom();
      if (room.players.size >= MAX_PLAYERS) {
        return ws.send(JSON.stringify({ type: 'error', message: '満員です' }));
      }
      const id = nextId++;
      const playing = room.phase === 'playing';
      player = {
        id, ws,
        name: String(msg.name || '').trim().slice(0, 12) || `player${id}`,
        color: COLORS[room.players.size % COLORS.length],
        current: playing ? room.start : '',
        clicks: 0,
        path: playing ? [room.start] : [],
        finishedAt: null,
        scroll: 0,
      };
      room.players.set(id, player);
      ws.send(JSON.stringify({ type: 'welcome', id }));
      broadcast();
      if (room.phase === 'lobby') startRound(room); // 最初の1人が入ったら自動開始
      return;
    }

    if (msg.type === 'name' && typeof msg.name === 'string') {
      player.name = msg.name.trim().slice(0, 12) || player.name;
      broadcast();
    } else if (msg.type === 'scroll' && room.phase === 'playing') {
      const r = Math.min(Math.max(Number(msg.r) || 0, 0), 1);
      player.scroll = r;
      const out = JSON.stringify({ type: 'scroll', id: player.id, r });
      for (const p of room.players.values()) {
        if (p !== player && p.ws.readyState === 1) p.ws.send(out);
      }
    } else if (msg.type === 'nav' && room.phase === 'playing' && player.finishedAt === null) {
      const title = String(msg.title || '').slice(0, 255);
      if (!title || title === player.current) return;
      player.current = title;
      player.scroll = 0;
      player.clicks++;
      if (player.path.length < 300) player.path.push(title);
      if (title === room.target) player.finishedAt = Date.now() - room.startedAt;
      checkDone();
      broadcast();
    }
  });

  ws.on('close', () => player && leave(player));
  ws.on('error', () => player && leave(player));
});

setInterval(() => {
  for (const c of [...wss.clients, ...virusWss.clients, ...quizWss.clients]) {
    if (!c.isAlive) { c.terminate(); continue; }
    c.isAlive = false;
    c.ping();
  }
}, 25000);

server.listen(PORT, () => console.log(`listening on ${PORT}`));
