// アニメ作品クイズ: 全員同時に出題するリアルタイムクイズ（サーバー権威）
const QUESTIONS = require('./quiz-questions');

const READY_MS = 5000, QUESTION_MS = 15000, REVEAL_MS = 4500, FINAL_MS = 15000;
const PLAN = [[1, 3], [2, 4], [3, 3]]; // [難易度, 問数]
const MAX_PLAYERS = 20;

const shuffle = (a) => a.map((v) => [Math.random(), v]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);

function buildGame() {
  const list = [];
  for (const [level, n] of PLAN) {
    const pool = shuffle(QUESTIONS.filter((q) => q.level === level)).slice(0, n);
    for (const q of pool) {
      const order = shuffle([0, 1, 2, 3]); // 選択肢をシャッフル
      list.push({
        level, text: q.q,
        choices: order.map((i) => q.choices[i]),
        correct: order.indexOf(q.answer),
      });
    }
  }
  return list;
}

function attach(wss) {
  const players = new Map();
  let nextId = 1, timer = null;
  let phase = 'idle', qs = [], idx = -1, endsAt = 0;

  const later = (ms, fn) => { clearTimeout(timer); endsAt = Date.now() + ms; timer = setTimeout(fn, ms); };

  function broadcast() {
    const q = qs[idx];
    const reveal = phase === 'reveal' || phase === 'final';
    const base = {
      type: 'state', phase, index: idx, total: qs.length, endsAt, now: Date.now(),
      players: [...players.values()].map((p) => ({
        id: p.id, name: p.name, score: p.score, answered: p.pick !== null,
        gain: reveal ? p.gain : 0, pick: phase === 'reveal' ? p.pick : null,
      })),
    };
    if (q && (phase === 'question' || phase === 'reveal')) {
      base.question = { text: q.text, choices: q.choices, level: q.level };
      if (phase === 'reveal') base.correct = q.correct;
    }
    const msg = JSON.stringify(base);
    for (const p of players.values()) if (p.ws.readyState === 1) p.ws.send(msg);
  }

  function startGame() {
    qs = buildGame(); idx = -1; phase = 'ready';
    for (const p of players.values()) { p.score = 0; p.pick = null; p.gain = 0; }
    later(READY_MS, nextQuestion);
    broadcast();
  }

  function nextQuestion() {
    idx++;
    if (idx >= qs.length) {
      phase = 'final';
      later(FINAL_MS, startGame);
      return broadcast();
    }
    phase = 'question';
    for (const p of players.values()) { p.pick = null; p.gain = 0; }
    later(QUESTION_MS, reveal);
    broadcast();
  }

  function reveal() {
    if (phase !== 'question') return;
    const q = qs[idx];
    for (const p of players.values()) {
      if (p.pick === q.correct) p.score += p.gain; else p.gain = 0;
    }
    phase = 'reveal';
    later(REVEAL_MS, nextQuestion);
    broadcast();
  }

  function leave(p) {
    if (!players.delete(p.id)) return;
    if (players.size === 0) { clearTimeout(timer); phase = 'idle'; qs = []; idx = -1; return; }
    if (phase === 'question' && [...players.values()].every((x) => x.pick !== null)) return reveal();
    broadcast();
  }

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    let me = null;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (!me) {
        if (m.type !== 'join') return;
        if (players.size >= MAX_PLAYERS) return ws.send(JSON.stringify({ type: 'error', message: '満員です' }));
        const id = nextId++;
        me = { id, ws, name: String(m.name || '').trim().slice(0, 12) || `player${id}`, score: 0, pick: null, gain: 0 };
        players.set(id, me);
        ws.send(JSON.stringify({ type: 'welcome', id }));
        if (phase === 'idle') startGame(); else broadcast();
        return;
      }
      if (m.type === 'name' && typeof m.name === 'string') {
        me.name = m.name.trim().slice(0, 12) || me.name; broadcast();
      } else if (m.type === 'answer' && phase === 'question' && me.pick === null) {
        const c = Number(m.choice);
        if (!Number.isInteger(c) || c < 0 || c > 3) return;
        me.pick = c;
        // 早く答えるほど高得点（100〜200点）。不正解なら reveal で0点にする
        const remain = Math.max(0, endsAt - Date.now());
        me.gain = 100 + Math.round(100 * remain / QUESTION_MS);
        if ([...players.values()].every((x) => x.pick !== null)) reveal(); else broadcast();
      }
    });
    ws.on('close', () => me && leave(me));
    ws.on('error', () => me && leave(me));
  });
}

module.exports = { attach };
