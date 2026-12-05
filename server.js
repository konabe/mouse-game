const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const W = 800, H = 600;
const HIT_RADIUS = 28;
const TICK_MS = 33;
const MAX_PLAYERS = 30;
const PUBLIC_DIR = path.join(__dirname, 'public');
const COLORS = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12', '#9b59b6', '#1abc9c', '#e67e22', '#e84393'];

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }
  const file = url === '/' ? '/index.html' : url;
  const full = path.normalize(path.join(PUBLIC_DIR, file));
  if (!full.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(full, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    const type = full.endsWith('.html') ? 'text/html; charset=utf-8'
      : full.endsWith('.js') ? 'text/javascript' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 1024 });
const players = new Map();
let nextId = 1;
let cheese = spawnCheese();

function spawnCheese() {
  return { x: 40 + Math.random() * (W - 80), y: 40 + Math.random() * (H - 80) };
}
const clamp = (v, max) => Math.min(Math.max(Number(v) || 0, 0), max);

wss.on('connection', (ws) => {
  if (players.size >= MAX_PLAYERS) {
    ws.close(1013, 'full');
    return;
  }
  const id = nextId++;
  const player = {
    id,
    name: `mouse${id}`,
    color: COLORS[id % COLORS.length],
    x: W / 2,
    y: H / 2,
    score: 0,
  };
  players.set(id, player);
  ws.isAlive = true;
  ws.send(JSON.stringify({ type: 'welcome', id, w: W, h: H }));

  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'move') {
      player.x = clamp(msg.x, W);
      player.y = clamp(msg.y, H);
    } else if (msg.type === 'name' && typeof msg.name === 'string') {
      player.name = msg.name.trim().slice(0, 12) || player.name;
    }
  });
  ws.on('close', () => players.delete(id));
  ws.on('error', () => players.delete(id));
});

setInterval(() => {
  for (const p of players.values()) {
    if (Math.hypot(p.x - cheese.x, p.y - cheese.y) < HIT_RADIUS) {
      p.score++;
      cheese = spawnCheese();
      break;
    }
  }
  const state = JSON.stringify({
    type: 'state',
    cheese,
    players: [...players.values()],
  });
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(state);
  }
}, TICK_MS);

// 死活監視（Render のプロキシによるアイドル切断の防止も兼ねる）
setInterval(() => {
  for (const client of wss.clients) {
    if (!client.isAlive) { client.terminate(); continue; }
    client.isAlive = false;
    client.ping();
  }
}, 25000);

server.listen(PORT, () => console.log(`listening on ${PORT}`));
