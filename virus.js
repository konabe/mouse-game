// こなたウイルスゲーム: 感染しながら逃げ回るリアルタイム対戦（サーバー権威）
const W = 900, H = 600, TICK_MS = 33;
const COUNT_MS = 5000, PLAY_MS = 90000, RESULT_MS = 8000;
const TOTAL = 8;                 // 人 + ボットの合計
const SPEED = { human: 7, humanInf: 7.4, bot: 5.4, botInf: 5.8 };
const INFECT_DIST = 34, INFECT_TICKS = 12, IMMUNE_TICKS = 150, PICK_DIST = 26;
const COLORS = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12', '#9b59b6', '#1abc9c', '#e67e22', '#e84393'];

function attach(wss) {
  const ents = new Map();
  let vaccines = [];
  let phase = 'count', phaseEnd = 0, result = null;
  let timer = null, nextId = 1, nextVaccineAt = 0, round = 0;

  const rnd = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const humans = () => [...ents.values()].filter((e) => !e.bot);

  function addBot() {
    const id = nextId++;
    ents.set(id, mk(id, `ボット${id}`, true, null));
  }
  function mk(id, name, bot, ws) {
    return { id, name, bot, ws, x: rnd(60, W - 60), y: rnd(60, H - 60), tx: W / 2, ty: H / 2,
      infected: false, immune: 0, gauge: 0, score: 0, wait: 0, color: COLORS[id % COLORS.length] };
  }
  function fillBots() {
    const bots = [...ents.values()].filter((e) => e.bot);
    const want = Math.max(0, TOTAL - humans().length);
    while (bots.length > want) ents.delete(bots.pop().id);
    for (let i = bots.length; i < want; i++) addBot();
  }

  function startCount() {
    fillBots();
    phase = 'count'; phaseEnd = Date.now() + COUNT_MS; result = null; vaccines = []; round++;
    for (const e of ents.values()) {
      e.infected = false; e.immune = 0; e.gauge = 0;
      e.x = rnd(60, W - 60); e.y = rnd(60, H - 60); e.tx = e.x; e.ty = e.y;
    }
  }
  function startPlay() {
    phase = 'play'; phaseEnd = Date.now() + PLAY_MS;
    const all = [...ents.values()];
    all[Math.floor(Math.random() * all.length)].infected = true;
    nextVaccineAt = Date.now() + 3000;
  }
  function endPlay(virusWon) {
    phase = 'result'; phaseEnd = Date.now() + RESULT_MS;
    if (!virusWon) for (const e of ents.values()) if (!e.infected) e.score += 3;
    result = virusWon ? 'ウイルスの勝ち！ 全員感染しました' : '生き残りの勝ち！ 時間切れ';
  }

  function aiBot(e) {
    if (--e.wait > 0) return;
    e.wait = 20 + Math.floor(Math.random() * 30);
    const others = [...ents.values()].filter((o) => o !== e);
    const near = (list) => list.reduce((b, o) => {
      const d = Math.hypot(o.x - e.x, o.y - e.y);
      return !b || d < b.d ? { o, d } : b;
    }, null);
    if (e.infected) {
      const t = near(others.filter((o) => !o.infected && o.immune <= 0));
      if (t) { e.tx = t.o.x; e.ty = t.o.y; e.wait = 8; return; }
    } else {
      const t = near(others.filter((o) => o.infected));
      if (t && t.d < 180) {
        const dx = e.x - t.o.x, dy = e.y - t.o.y, n = Math.hypot(dx, dy) || 1;
        e.tx = clamp(e.x + (dx / n) * 140, 20, W - 20); e.ty = clamp(e.y + (dy / n) * 140, 20, H - 20);
        e.wait = 6; return;
      }
      const v = near(vaccines.map((q) => ({ x: q.x, y: q.y })));
      if (v && v.d < 120) { e.tx = v.o.x; e.ty = v.o.y; return; }
    }
    e.tx = rnd(20, W - 20); e.ty = rnd(20, H - 20);
  }

  function step() {
    const now = Date.now();
    if (phase === 'count' && now >= phaseEnd) startPlay();
    else if (phase === 'result' && now >= phaseEnd) startCount();

    if (phase === 'play') {
      for (const e of ents.values()) {
        if (e.bot) aiBot(e);
        const sp = e.bot ? (e.infected ? SPEED.botInf : SPEED.bot) : (e.infected ? SPEED.humanInf : SPEED.human);
        const dx = e.tx - e.x, dy = e.ty - e.y, d = Math.hypot(dx, dy);
        if (d > 0.5) { const k = Math.min(d, sp) / d; e.x += dx * k; e.y += dy * k; }
        if (e.immune > 0) e.immune--;
      }
      const all = [...ents.values()];
      const sick = all.filter((e) => e.infected);
      for (const h of all) {
        if (h.infected || h.immune > 0) { h.gauge = 0; continue; }
        let src = null, best = INFECT_DIST;
        for (const s of sick) {
          const d = Math.hypot(s.x - h.x, s.y - h.y);
          if (d < best) { best = d; src = s; }
        }
        if (src) {
          if (++h.gauge >= INFECT_TICKS) { h.infected = true; h.gauge = 0; src.score += 1; }
        } else h.gauge = Math.max(0, h.gauge - 1);
      }
      // ワクチン
      if (now >= nextVaccineAt && vaccines.length < 3) {
        vaccines.push({ x: rnd(40, W - 40), y: rnd(40, H - 40) });
        nextVaccineAt = now + 6000;
      }
      for (const e of all) {
        const i = vaccines.findIndex((q) => Math.hypot(q.x - e.x, q.y - e.y) < PICK_DIST);
        if (i >= 0) { vaccines.splice(i, 1); e.infected = false; e.immune = IMMUNE_TICKS; e.gauge = 0; }
      }
      if (all.every((e) => e.infected)) endPlay(true);
      else if (now >= phaseEnd) endPlay(false);
    }
    broadcast(now);
  }

  function broadcast(now) {
    const msg = JSON.stringify({
      type: 'state', phase, left: Math.max(0, phaseEnd - now), result, round,
      vaccines,
      ents: [...ents.values()].map((e) => ({
        id: e.id, name: e.name, bot: e.bot, color: e.color, score: e.score,
        x: Math.round(e.x), y: Math.round(e.y), inf: e.infected, imm: e.immune > 0, g: e.gauge / INFECT_TICKS,
      })),
    });
    for (const e of ents.values()) if (!e.bot && e.ws.readyState === 1) e.ws.send(msg);
  }

  function leave(e) {
    if (!ents.delete(e.id)) return;
    if (humans().length === 0) { clearInterval(timer); timer = null; ents.clear(); vaccines = []; }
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
        if (humans().length >= TOTAL) return ws.send(JSON.stringify({ type: 'error', message: '満員です' }));
        const id = nextId++;
        me = mk(id, String(m.name || '').trim().slice(0, 12) || `player${id}`, false, ws);
        // ボットと入れ替わる（総数を保つ）
        const bot = [...ents.values()].find((e) => e.bot);
        if (bot) ents.delete(bot.id);
        ents.set(id, me);
        ws.send(JSON.stringify({ type: 'welcome', id, w: W, h: H }));
        if (!timer) { startCount(); timer = setInterval(step, TICK_MS); }
        return;
      }
      if (m.type === 'move') { me.tx = clamp(Number(m.x) || 0, 0, W); me.ty = clamp(Number(m.y) || 0, 0, H); }
      else if (m.type === 'name' && typeof m.name === 'string') me.name = m.name.trim().slice(0, 12) || me.name;
    });
    ws.on('close', () => me && leave(me));
    ws.on('error', () => me && leave(me));
  });
}

module.exports = { attach };
