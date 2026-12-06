// Характер «Гений» (эксперимент, в лобби пока не показывается: в турнирах 3 игроков он сильнее «Эксперта»
// лишь на уровне шума — 37,9% побед против 37,5% на тех же раскладах). Сочетает стратегии по ситуации на поле.
// Каждый ход он спрашивает у «Эксперта» с разными характерами (обычный, осторожный, магистральщик, перехватчик,
// коллекционер, турист, пограничник), какой ход тот сделал бы, и проигрывает каждый вариант до конца партии
// несколько раз. Выбирается ход с лучшим средним итогом: «мои очки минус лучший соперник».
// Играет честно: скрытое (руки и маршруты соперников, порядок колод) он не видит, а каждый раз заново
// придумывает правдоподобный вариант по тому, что видно на столе (сколько у кого карт, чья сеть куда тянется).
import { stateFromView } from '../engine/viewstate.js';
import { CARD_TYPES, COLORS } from '../engine/data.js';
import { makeRng } from '../engine/rng.js';

// характеры-кандидаты: каждый предлагает свой ход
const CANDIDATE_STYLES = ['', 'careful', 'express', 'blocker', 'collector', 'tourist', 'border'];
export const GENIUS_TUNE = {};   // для турниров: { budget, min, max, level }
const BUDGET_MS = 1400;     // сколько думать над ходом (примерно; в браузере хозяина)
const MIN_ROLLOUTS = 3, MAX_ROLLOUTS = 10;
const ROLL_LEVEL = 'strong'; // кем играются продолжения (быстрее «Эксперта», но планирует сеть)

const key = (a) => JSON.stringify(a, Object.keys(a).sort());

function shuffleArr(rng, a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng.next() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
/** Взвешенная выборка k элементов без возвращения. */
function pickWeighted(rng, items, weights, k) {
  const it = [...items], w = [...weights], out = [];
  while (out.length < k && it.length) {
    const sum = w.reduce((a, b) => a + b, 0);
    let x = rng.next() * sum, i = 0;
    while (i < it.length - 1 && (x -= w[i]) > 0) i++;
    out.push(it[i]); it.splice(i, 1); w.splice(i, 1);
  }
  return out;
}

/** Правдоподобное полное состояние по виду игрока: скрытое заполняется случайно, но согласованно с видимым. */
export function determinize(M, v, rng) {
  const st = stateFromView(v);
  const me = v.me, n = v.n;
  st.seed = Math.floor(rng.next() * 2 ** 31); st.rng = st.seed;
  // ---- карты составов: всего по 12 каждого цвета и 14 Локомотивов
  const pool = [];
  const known = Object.fromEntries(CARD_TYPES.map((c) => [c, 0]));
  for (const [c, k] of Object.entries(v.hand || {})) known[c] += k;
  for (const c of v.faceUp) known[c] = (known[c] || 0) + 1;
  for (const [c, k] of Object.entries(v.discardCounts || {})) known[c] += k;
  for (const c of COLORS) for (let i = 0; i < Math.max(0, 12 - known[c]); i++) pool.push(c);
  for (let i = 0; i < Math.max(0, 14 - known.loco); i++) pool.push('loco');
  shuffleArr(rng, pool);
  const take = (k) => { const out = pool.splice(0, k); while (out.length < k) out.push(COLORS[Math.floor(rng.next() * COLORS.length)]); return out; };
  st.hands = v.players.map((_, s) => {
    if (s === me) return { ...v.hand };
    const h = Object.fromEntries(CARD_TYPES.map((c) => [c, 0]));
    for (const c of take(v.handCounts[s])) h[c]++;
    return h;
  });
  st.warehouses = v.warehouseCounts.map((k) => take(k));
  st.deck = take(v.deckCount);
  st.discard = []; for (const [c, k] of Object.entries(v.discardCounts || {})) for (let i = 0; i < k; i++) st.discard.push(c);
  shuffleArr(rng, st.discard);

  // ---- маршруты соперников: вероятнее те, концы которых уже в их сети
  const cfg = v.cfg;
  const sets = cfg.tickets === 'extended' ? ['base', 'extended'] : cfg.tickets === 'bigcities' ? (n >= 4 ? ['bigcities', 'extended'] : ['bigcities'])
    : cfg.tickets === 'mega' ? ['base', 'extended', 'bigcities'] : ['base'];
  const longSets = cfg.tickets === 'mega' ? ['long', 'transit'] : cfg.tickets === 'bigcities' ? [] : ['long'];
  const mineT = new Set([...(v.tickets[me] || []), ...(v.ticketRow || []), ...(v.pending?.offer || [])]);
  const netCities = (s) => { const c = new Set(); for (const [rid, o] of Object.entries(v.claims)) if (o === s) { c.add(M.routes[rid].from); c.add(M.routes[rid].to); } for (const [city, arr] of Object.entries(v.stationsAt || {})) if (arr.includes(s)) c.add(city); return c; };
  let free = M.map.tickets.filter((t) => (sets.includes(t.set) || longSets.includes(t.set)) && !mineT.has(t.id)).map((t) => t.id);
  st.tickets = v.players.map((_, s) => {
    if (s === me) return [...v.tickets[me]];
    const net = netCities(s);
    const w = free.map((id) => { const T = M.tickets[id]; return 1 + 4 * ((net.has(T.from) ? 1 : 0) + (net.has(T.to) ? 1 : 0)); });
    const got = pickWeighted(rng, free, w, v.ticketCounts[s]);
    free = free.filter((id) => !got.includes(id));
    return got;
  });
  const isLong = (id) => longSets.includes(M.tickets[id].set);
  st.ticketDeck = shuffleArr(rng, free.filter((id) => !isLong(id))).slice(0, v.ticketDeckCount);
  st.longDeck = shuffleArr(rng, free.filter(isLong));

  // ---- открытки (тайные), путевые карты, скрытая третья цель
  if (cfg.modules.tourism && !v.pcRow) {
    let pf = M.map.tourist.map((p) => p.id).filter((id) => !(v.postcards[me] || []).includes(id) && !(v.pending?.postOffer || []).includes(id));
    shuffleArr(rng, pf);
    st.postcards = v.players.map((_, s) => (s === me ? [...v.postcards[me]] : pf.splice(0, v.postcardCounts[s])));
    st.postcardDeck = pf.slice(0, v.postcardDeckCount);
  } else if (v.pcRow) {
    const seen = new Set([...v.pcRow, ...(v.pcWon || []).flat()]);
    st.postcardDeck = shuffleArr(rng, M.map.tourist.map((p) => p.id).filter((id) => !seen.has(id))).slice(0, v.postcardDeckCount);
    st.postcards = v.players.map(() => []);
  } else { st.postcards = v.players.map(() => []); st.postcardDeck = []; }
  if (cfg.modules.routeCards) {
    const used = new Set([...(v.routeCards[me] || []), ...(v.routeCardsUsed || []).flat()]);
    const rf = shuffleArr(rng, M.map.events.map((e) => e.id).filter((id) => !used.has(id)));
    st.routeCards = v.players.map((_, s) => (s === me ? [...v.routeCards[me]] : rf.splice(0, v.routeCardCounts[s])));
    st.routeCardDeck = rf.slice(0, v.routeCardDeckCount);
  }
  st.routeCardsUsed = v.routeCardsUsed;
  if (v.goals.total > v.goals.open.length) {
    const pool2 = M.map.goals.filter((g) => (!g.requires || cfg.modules[g.requires]) && !v.goals.open.includes(g.id)).map((g) => g.id);
    st.goals = { ...st.goals, ids: [...v.goals.open, ...shuffleArr(rng, pool2).slice(0, v.goals.total - v.goals.open.length)] };
  }
  st.stats = v.stats; st.scoreHist = v.scoreHist; st.claimLog = v.claimLog; st.goalLog = v.goalLog;
  st.seq = v.seq;
  return st;
}

/** Доиграть партию до конца; вернуть «мои очки − лучший соперник». */
function rollout(E, st0, me, action, botAction, rng) {
  let st = E.apply(st0, { ...action, seat: me }).state;
  let steps = 0;
  while (st.phase !== 'over' && steps < 1500) {
    const ws = E.waitingFor(st);
    if (!ws.length) break;
    for (const s of ws) {
      const a = botAction(E, st, s, GENIUS_TUNE.level || ROLL_LEVEL, rng);
      if (!a) continue;
      try { st = E.apply(st, a).state; } catch { st = E.apply(st, { type: 'draw', seat: s, source: 'deck' }).state; }
      steps++;
      if (st.phase === 'over') break;
    }
  }
  if (st.phase !== 'over' || !st.result) return null;
  const tot = st.result.rows.map((r) => r.total);
  const best = Math.max(...tot.filter((_, i) => i !== me));
  const m = tot[me] - best;
  return m + (m > 0 ? 15 : 0);   // победа важнее разницы в очках
}

/** Размышление «Гения» по шагам: после каждого круга проигрышей уступает (yield), чтобы страница не подвисала. */
function* think(expert, botAction, E, v, legal, rng, opts = {}) {
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const t0 = now();
  // кандидаты от разных характеров
  const cands = new Map();
  for (const s of GENIUS_TUNE.styles || CANDIDATE_STYLES) {
    let a = null;
    try { a = expert(E, v, legal, rng, s); } catch { a = null; }
    if (a && !a.template) { const k = key(a); if (!cands.has(k)) cands.set(k, { a, sum: 0, n: 0, by: s, res: [] }); }
  }
  const list = [...cands.values()];
  if (list.length <= 1 || v.phase !== 'play') return list[0]?.a ?? null;
  // глубоко думаем там, где решение дорогое: добор и выбор маршрутов (их цена — десятки очков);
  // остальные ходы «Эксперт» и так делает хорошо, а шум проигрышей там только мешает
  const big = list.some((c) => c.a.type === 'tickets' || c.a.type === 'keep');
  if (!big && !GENIUS_TUNE.all) return list[0].a;
  const budget = opts.budget ?? GENIUS_TUNE.budget ?? BUDGET_MS;
  const MINR = GENIUS_TUNE.min ?? MIN_ROLLOUTS, MAXR = GENIUS_TUNE.max ?? MAX_ROLLOUTS;
  // общие случайные числа: в i-м проигрыше у всех кандидатов одна и та же «скрытая правда» и тот же жребий
  let i = 0;
  while (i < MAXR && (i < MINR || now() - t0 < budget)) {
    const seed = Math.floor(rng.next() * 2 ** 31);
    for (const c of list) {
      let r = null;
      try {
        const st = determinize(E.M, v, makeRng(seed));
        r = rollout(E, st, v.me, c.a, botAction, makeRng(seed ^ 0x5bd1e995));
      } catch { r = null; }
      c.res.push(r);
      if (r != null) { c.sum += r; c.n++; }
    }
    i++;
    yield;
    if (now() - t0 > budget * 2.5) break;
  }
  // Отступаем от хода «обычного Эксперта» (первый кандидат) только при уверенном перевесе:
  // парные разности на одних и тех же раскладах, среднее > margin и > 2 стандартных ошибок.
  const base = list[0]; const margin = GENIUS_TUNE.margin ?? 4, z = GENIUS_TUNE.z ?? 2;
  let best = base, bestD = 0;
  for (const c of list.slice(1)) {
    const d = [];
    for (let k = 0; k < c.res.length; k++) if (c.res[k] != null && base.res[k] != null) d.push(c.res[k] - base.res[k]);
    if (d.length < 3) continue;
    const mean = d.reduce((a, b) => a + b, 0) / d.length;
    const sd = Math.sqrt(d.reduce((a, b) => a + (b - mean) ** 2, 0) / (d.length - 1)) || 1e-9;
    if (mean > margin && mean > z * sd / Math.sqrt(d.length) && mean > bestD) { best = c; bestD = mean; }
  }
  return best.a;
}

/** Ход «Гения» (сразу). smartMove — фабрика ходов «Эксперта», botAction — общий запуск бота (для продолжений). */
export function geniusMove(smartMove, botAction) {
  const expert = smartMove('expert');
  return (E, v, legal, rng, _style, opts) => {
    const it = think(expert, botAction, E, v, legal, rng, opts);
    for (;;) { const r = it.next(); if (r.done) return r.value; }
  };
}
/** То же, но с передышками для страницы (в браузере хозяина). */
export function geniusMoveAsync(smartMove, botAction) {
  const expert = smartMove('expert');
  return async (E, v, legal, rng, _style, opts) => {
    const it = think(expert, botAction, E, v, legal, rng, opts);
    for (;;) { const r = it.next(); if (r.done) return r.value; await new Promise((res) => setTimeout(res, 0)); }
  };
}
