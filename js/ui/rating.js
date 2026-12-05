// Рейтинг игроков: по итогам законченных партий, которые хранятся на сервере (таблица game_results).
// У всех игроков одного сервера рейтинг одинаковый. Если таблицы ещё нет — показывается рейтинг этого браузера.
import { h, toast, modal } from './dom.js';
import { supabaseConfigured, backend } from '../net/client.js';
import { listSessions, listResults, getPref } from '../net/sessions.js';
import { tr } from '../i18n.js';

const fmtDate = (t) => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' }) + ' ' + d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }); };

/** Загрузить законченные партии: [{ room_id, code, finished_at, rows: [{name,total,bot}] }] по местам. */
async function loadGames(kind) {
  const api = await backend(kind);
  // свои партии этого сервера, о которых сервер мог ещё не знать (закончились до 1.16) — записать итог
  const mine = listSessions().filter((s) => s.backend === kind && !s.gone);
  await Promise.race([
    Promise.all(mine.map((s) => api.rpc('record_result', { p_room: s.room_id }).catch(() => null))),
    new Promise((r) => setTimeout(r, 5000)),
  ]);
  return api.select('game_results', {}, { order: 'finished_at', asc: false, limit: 2000 });
}

function compute(games, withBots) {
  const by = new Map();
  for (const g of games) g.rows.forEach((r, place) => {
    if (!withBots && (r.bot || / \(бот\)$/.test(r.name || ''))) return;
    const key = (r.name || '').trim().toLowerCase();
    if (!key) return;
    const x = by.get(key) || { name: r.name, games: 0, wins: 0, sum: 0, best: 0, places: 0 };
    x.games++; x.sum += r.total; x.best = Math.max(x.best, r.total); x.places += place + 1;
    if (place === 0) x.wins++;
    by.set(key, x);
  });
  return [...by.values()].sort((a, b) => b.wins - a.wins || b.wins / b.games - a.wins / a.games || b.sum / b.games - a.sum / a.games);
}

export async function ratingDialog(kind = null) {
  kind ||= supabaseConfigured() ? getPref('backend', 'supabase') : 'demo';
  const t = toast('Загружаю рейтинг…', 'info', 8000);
  let games = null, note = '';
  try {
    games = (await loadGames(kind)).map((g) => ({ ...g, rows: g.rows || [] }));
    note = tr(`По всем законченным партиям на сервере: ${games.length}. Рейтинг общий — у всех игроков одинаковый.`);
  } catch (e) {
    // таблицы рейтинга на сервере нет (база не обновлена) или сеть недоступна — рейтинг этого браузера
    games = listResults().map((g) => ({ rows: g.result.rows, finished_at: g.created, code: '' }));
    note = tr(`Общий рейтинг недоступен (${e.message}). Показаны партии этого браузера: ${games.length}. Чтобы рейтинг был общим, хозяину сервера нужно выполнить supabase/results.sql.`);
  }
  t?.remove?.();
  let withBots = true;
  const box = h('div');
  const render = () => {
    const rows = compute(games, withBots);
    box.replaceChildren(
      rows.length ? h('table.rtable.rating', h('tr', ['#', 'Игрок', 'Победы', 'Партий', '% побед', 'Средние очки', 'Лучший счёт', 'Среднее место'].map((x) => h('th', x))),
        rows.map((x, i) => h('tr' + (i === 0 ? '.top' : ''), h('td', i + 1), h('td', i === 0 ? '🏆 ' : '', x.name), h('td', x.wins), h('td', x.games), h('td', `${Math.round((100 * x.wins) / x.games)}%`),
          h('td', Math.round(x.sum / x.games)), h('td', x.best), h('td', (x.places / x.games).toFixed(1)))))
        : h('p', 'Законченных партий пока нет. Сыграйте партию до конца — она появится в рейтинге.'));
  };
  render();
  const recent = games.slice(0, 15);
  modal({
    title: 'Рейтинг игроков', wide: true,
    body: h('div',
      h('p.small.muted', note),
      h('label.row.small', h('input', { type: 'checkbox', checked: true, onchange: (e) => { withBots = e.target.checked; render(); } }), 'Показывать ботов'),
      box,
      recent.length ? h('details.recent', h('summary', `Последние партии (${recent.length})`),
        h('table.rtable.small', h('tr', ['Когда', 'Код', 'Места и очки'].map((x) => h('th', x))),
          recent.map((g) => h('tr', h('td', fmtDate(g.finished_at)), h('td', h('span.code', g.code || '—')),
            h('td', g.rows.map((r, i) => `${i + 1}. ${r.name} ${r.total}`).join(' · ')))))) : null),
    buttons: [{ text: 'Закрыть', primary: true, onClick: (c) => c() }],
  });
}
