// Лобби сетевой партии и подготовка офлайн-партии с ботами.
import { tr } from '../i18n.js';
import { h, clear, toast, copyText } from './dom.js';
import { settingsForm, DEFAULT_CFG } from './settings.js';
import { PLAYER_COLORS, PLAYER_COLOR_NAMES, playerColor } from '../net/room.js';
import { BOTS, STYLES } from '../bots/index.js';

// Имена ботов по умолчанию (можно вписать любое). Характер по умолчанию — случайный и скрытый до конца партии.
export const BOT_NAMES = ['Янка', 'Алеся', 'Язэп', 'Паўлінка', 'Кастусь', 'Лявониха', 'Алесь'];
export const DEFAULT_BOT = 'expert.random';
const SMART = ['strong', 'expert'];
const splitLevel = (lv) => { const [level, style = ''] = String(lv || 'medium').split('.'); return { level, style }; };
const joinLevel = (level, style) => (SMART.includes(level) && style ? `${level}.${style}` : level);
const STYLE_OPTS = [['random', 'Случайный (скрыт)', 'характер выбирается случайно и откроется только в конце партии'], ...Object.entries(STYLES).sort(([a], [b]) => (b === 'genius') - (a === 'genius')).map(([k, x]) => [k, x.name, x.desc])];
const baseName = (name) => String(name || '').replace(/\s*\(бот\)\s*$/, '').trim();
const fullName = (name) => `${(baseName(name) || 'Бот').slice(0, 16)} (бот)`;
/** Поля бота: имя, уровень, характер. onChange({ name?, level? }) — level уже в виде «expert.tourist». */
function botControls(name, lv, onChange, editable = true, taken = []) {
  const { level, style } = splitLevel(lv);
  const cur = baseName(name);
  const names = BOT_NAMES.includes(cur) || !cur ? BOT_NAMES : [cur, ...BOT_NAMES];
  const custom = (sel) => {
    const inp = h('input.botname', { value: cur, maxlength: 16, placeholder: 'Имя бота', style: { width: '110px' },
      onchange: (e) => onChange({ name: fullName(e.target.value) }),
      onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { inp.replaceWith(sel); sel.value = cur; } } });
    sel.replaceWith(inp); inp.focus(); inp.select();
  };
  const nameSel = h('select.botname', { disabled: !editable, title: 'Имя бота — выберите из списка или «своё имя…»', style: { minWidth: '110px' },
    onchange: (e) => { if (e.target.value === '__custom__') custom(e.target); else onChange({ name: fullName(e.target.value) }); } },
    names.map((n) => h('option', { value: n, selected: n === cur, disabled: n !== cur && taken.includes(n), title: n !== cur && taken.includes(n) ? 'Имя уже занято другим ботом' : null }, n)),
    h('option', { value: '__custom__' }, '✎ своё имя…'));
  return h('span.botctl', { style: { display: 'inline-flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center', verticalAlign: 'middle' } },
    h('span', '🤖'), nameSel,
    h('select', { disabled: !editable, title: 'Сила бота', onchange: (e) => onChange({ level: joinLevel(e.target.value, style || 'random') }) }, Object.entries(BOTS).map(([k, b]) => h('option', { value: k, selected: level === k }, b.name))),
    SMART.includes(level) ? h('select', { disabled: !editable, style: { minWidth: '170px' }, title: 'Характер: ' + STYLE_OPTS.map(([, n, d]) => `${n} — ${d}`).join('; '), onchange: (e) => onChange({ level: joinLevel(level, e.target.value) }) },
      STYLE_OPTS.map(([k, n, d]) => h('option', { value: k, selected: style === k, title: d }, n))) : null,
  );
}
import { getPref } from '../net/sessions.js';

const COLOR_KEYS = Object.keys(PLAYER_COLORS);
// taken — цвета других игроков: выбрать их нельзя (в списке они серые)
const colorSelect = (value, disabled, onchange, taken = []) => h('select', { disabled, onchange: (e) => onchange(e.target.value), style: { minWidth: '110px' } },
  COLOR_KEYS.map((c) => h('option', { value: c, selected: c === value, disabled: c !== value && taken.includes(c), title: c !== value && taken.includes(c) ? 'Этот цвет уже занят другим игроком' : null }, PLAYER_COLOR_NAMES[c])));
const swatch = (c) => h('span.dot', { style: { background: c ? playerColor(c) : '#ccc', width: '16px', height: '16px' } });

/** Лобби: хозяин настраивает места и модули, гости видят настройки и ждут старта. */
export function renderLobby(root, app, lobby, session) {
  const M = app.E.M;
  let form = null; let saveT = null; let formPlayers = 0; let renderStart = () => {};
  const saveCfg = (cfg) => { clearTimeout(saveT); saveT = setTimeout(() => lobby.save(cfg, null).catch((e) => toast(e.message, 'err')), 400); };
  const freeName = (seat) => { const used = new Set(lobby.seats.filter((x) => x.kind === 'bot').map((x) => baseName(x.name))); return BOT_NAMES.find((n) => !used.has(n)) || BOT_NAMES[seat % BOT_NAMES.length]; };
  const botName = (s) => (s.name && / \(бот\)$/.test(s.name) ? s.name : fullName(freeName(s.seat)));
  const seatPayload = (s, patch) => ({ seat: s.seat, kind: s.kind, bot_level: s.bot_level, color: s.color, name: s.kind === 'bot' ? botName(s) : undefined, ...patch });
  const setSeat = async (s, patch) => {
    if (patch.kind === 'bot' && !s.bot_level) patch.bot_level = DEFAULT_BOT;
    if (patch.kind === 'bot' && s.kind !== 'bot') patch.name = fullName(freeName(s.seat));
    const list = [seatPayload(s, patch)];
    if (patch.color) { // поменяться цветом, если он занят
      const other = lobby.seats.find((x) => x.seat !== s.seat && x.kind !== 'closed' && x.color === patch.color);
      if (other) list.push(seatPayload(other, { color: s.color || freeColor(other.seat) }));
    }
    if (patch.kind && patch.kind !== 'closed' && !patch.color && (!s.color || colorTaken(s.color, s.seat))) list[0].color = freeColor(s.seat);
    try { await lobby.save(null, list); } catch (e) { toast('Не удалось изменить место: ' + e.message, 'err', 9000); render(); }
  };
  const colorTaken = (c, except) => lobby.seats.some((x) => x.seat !== except && x.kind !== 'closed' && x.color === c);
  let fixingColors = false;
  // Хозяин сам разводит совпавшие цвета (например, гость вошёл со старым цветом места).
  const fixColors = () => {
    if (!lobby.isHost || fixingColors || lobby.room?.status !== 'lobby') return;
    const act = lobby.seats.filter((x) => x.kind !== 'closed' && (x.kind === 'bot' || x.uid));
    const dup = act.find((x) => x.seat !== 0 && (!x.color || act.some((y) => y.seat < x.seat && y.color === x.color)));
    if (!dup) return;
    const used = new Set(act.filter((y) => y.seat !== dup.seat).map((y) => y.color));
    const c = COLOR_KEYS.find((k) => !used.has(k)); if (!c) return;
    fixingColors = true;
    lobby.save(null, [seatPayload(dup, { color: c })]).catch(() => {}).finally(() => { fixingColors = false; });
  };
  const freeColor = (except) => COLOR_KEYS.find((c) => !lobby.seats.some((x) => x.seat !== except && x.kind !== 'closed' && x.color === c)) || 'violet';

  const render = () => {
    const room = lobby.room; const isHost = lobby.isHost; const me = lobby.mySeat;
    if (!room) return;
    fixColors();
    if (room.status !== 'lobby') { app.openRoom(session.backend, room.id); return; }
    const active = lobby.seats.filter((s) => s.kind !== 'closed');
    const waitingHumans = active.filter((s) => s.kind === 'human' && !s.uid);
    const rows = lobby.seats.map((s) => {
      const mine = s.seat === me;
      const online = s.kind === 'bot' || lobby.online.has(s.seat) || mine;
      let who;
      if (s.kind === 'closed') who = h('span.muted', 'закрыто');
      else if (s.kind === 'bot') who = isHost ? h('span', botControls(s.name, s.bot_level, (p) => setSeat(s, p.level ? { bot_level: p.level } : { name: p.name }), true, lobby.seats.filter((x) => x.kind === 'bot' && x.seat !== s.seat).map((x) => baseName(x.name)))) : h('span', '🤖 ', s.name || 'Бот', (() => { const sty = splitLevel(s.bot_level).style; const st = STYLES[sty]; return sty === 'random' ? h('span.small.muted', ' · характер скрыт') : st && sty ? h('span.small.muted', ` · ${st.name}`) : null; })());
      else if (s.uid) who = mine ? h('input', { value: s.name || '', maxlength: 20, style: { width: '140px' }, onchange: (e) => lobby.setMe(e.target.value, null).catch((x) => toast(x.message, 'err')) }) : h('span', s.name || 'Игрок', ' ', h('span.on' + (online ? '.yes' : ''), { class: 'dot', style: { width: '8px', height: '8px', background: online ? '#3BB54A' : '#aaa' } }));
      else who = h('span.muted', 'ждём игрока…');
      const kindSel = isHost && s.seat !== 0 ? h('select', { onchange: (e) => setSeat(s, { kind: e.target.value }) },
        h('option', { value: 'human', selected: s.kind === 'human' }, 'Человек'), h('option', { value: 'bot', selected: s.kind === 'bot' }, 'Бот'), h('option', { value: 'closed', selected: s.kind === 'closed' }, 'Закрыто')) : null;
      const lvlSel = null;   // уровень и характер — рядом с именем бота
      const col = s.kind === 'closed' ? null : (isHost || mine) ? colorSelect(s.color, false, (c) => (mine && !isHost ? lobby.setMe(null, c) : setSeat(s, { color: c })), lobby.seats.filter((x) => x.seat !== s.seat && x.kind !== 'closed').map((x) => x.color)) : swatch(s.color);
      return h('tr', h('td', s.seat + 1), h('td', s.kind !== 'closed' ? swatch(s.color) : null), h('td', who, s.seat === 0 ? h('span.badge', 'хозяин') : null, mine ? h('span.badge.gold', 'вы') : null), h('td', kindSel, ' ', lvlSel), h('td', col));
    });
    if (isHost && (!form || formPlayers !== active.length)) {
      const base = form ? form.getConfig() : room.config && Object.keys(room.config).length ? room.config : DEFAULT_CFG;
      form = settingsForm(M, base, { editable: true, players: active.length, onChange: (c) => { saveCfg(c); renderStart(); } });
      formPlayers = active.length;
    } else if (!isHost) form = settingsForm(M, room.config, { editable: false, players: active.length });
    const link = app.inviteLink(room.code);
    const startBtn = h('button.primary', { onclick: () => start(startBtn) }, 'Начать партию');
    const startInfo = h('div.small');
    renderStart = () => {
      const problems = [];
      if (active.length < 2) problems.push('нужно хотя бы 2 игрока');
      if (waitingHumans.length) problems.push(`ждём игроков: ${waitingHumans.length} (или закройте место / поставьте бота)`);
      if (form && !form.valid()) problems.push('выберите ровно 3 цели');
      if (new Set(active.map((x) => x.color)).size < active.length) problems.push('у двух игроков одинаковый цвет');
      startBtn.disabled = problems.length > 0;
      startInfo.textContent = problems.length ? tr('Чтобы начать: ') + problems.map((x) => tr(x)).join('; ') : tr('Всё готово.');
    };
    renderStart();
    clear(root).append(h('div.screen',
      h('div.row', h('button.link', { onclick: () => app.go('#/') }, '← на главную'), h('span.grow'), h('span.small.muted', session.backend === 'demo' ? 'Демо-сеть: игроки — другие вкладки этого браузера' : 'Сервер: Supabase')),
      h('div.lobby-grid',
        h('div.panel',
          h('h2', 'Комната ', h('span.code.bigcode', room.code)),
          h('div.row', h('button.small', { onclick: () => copyText(link) }, 'Скопировать ссылку-приглашение'), h('button.small', { onclick: () => copyText(room.code) }, 'Скопировать код')),
          h('p.small.muted', 'Друзья открывают ссылку или вводят код на главной странице.' + (session.backend === 'demo' ? ' В демо-сети — откройте ссылку в новой вкладке этого же браузера.' : '')),
          h('h3', 'Места'), h('table.seats', rows),
          session.return_code ? h('div.notice', 'Ваш код возврата: ', h('b.code', `${Number(session.seat) + 1}-${session.return_code}`), ' — сохраните его, чтобы продолжить партию с другого устройства. ', h('button.link.small', { onclick: () => copyText(`${Number(session.seat) + 1}-${session.return_code}`) }, 'копировать')) : null),
        h('div.panel',
          h('h2', 'Настройки партии'), isHost ? null : h('p.small.muted', 'Настройки меняет хозяин.'),
          form, isHost ? h('div.col', startBtn, startInfo) : h('div.notice', 'Ждём, когда хозяин начнёт партию…')))));
  };
  const start = async (btn) => {
    btn.disabled = true;
    try {
      const cfg = { ...form.getConfig(), love: getPref('love', '0') === '1' };
      await lobby.save(cfg, null);
      await lobby.load();
      await app.startHosted(session, lobby, cfg);
    } catch (e) { toast(e.message, 'err', 7000); btn.disabled = false; }
  };
  lobby.on(render);
  render();
}

/** Подготовка партии с ботами (без сети). */
export function renderOffline(root, app) {
  const M = app.E.M;
  const me = { name: getPref('name', '') || 'Игрок', color: 'pink' };
  const mkBot = (i, color) => ({ level: DEFAULT_BOT, color, name: fullName(BOT_NAMES[i % BOT_NAMES.length]), preset: i });
  const bots = [mkBot(0, 'cyan'), mkBot(1, 'lime')];
  let cfg = { ...DEFAULT_CFG };
  const box = h('div');
  const render = () => {
    const form = settingsForm(M, cfg, { players: bots.length + 1, online: false, onChange: (c) => { cfg = c; } });
    const used = () => [me.color, ...bots.map((b) => b.color)];
    const nextColor = () => COLOR_KEYS.find((c) => !used().includes(c));
    clear(box).append(h('div.screen',
      h('button.link', { onclick: () => app.go('#/') }, '← на главную'),
      h('div.lobby-grid',
        h('div.panel',
          h('h2', 'Игроки'),
          h('table.seats',
            h('tr', h('td', '1'), h('td', swatch(me.color)), h('td', h('input', { value: me.name, maxlength: 20, onchange: (e) => { me.name = e.target.value.trim() || 'Игрок'; } }), h('span.badge.gold', 'вы')), h('td'), h('td', colorSelect(me.color, false, (c) => { const o = bots.find((b) => b.color === c); if (o) o.color = me.color; me.color = c; render(); }))),
            bots.map((b, i) => h('tr', h('td', i + 2), h('td', swatch(b.color)),
              h('td', botControls(b.name, b.level, (p) => { if (p.name) { b.name = p.name; render(); } if (p.level) { b.level = p.level; render(); } }, true, bots.filter((x) => x !== b).map((x) => baseName(x.name)))),
              h('td'),
              h('td', colorSelect(b.color, false, (c) => { b.color = c; render(); }, [me, ...bots].filter((x) => x !== b).map((x) => x.color)), ' ',
                h('button.small', { disabled: bots.length <= 1, onclick: () => { bots.splice(i, 1); render(); }, title: 'Убрать бота' }, '×'))))),
          h('div.row', h('button.small', { disabled: bots.length >= 4, onclick: () => { const used = new Set(bots.map((b) => baseName(b.name))); const k = Math.max(0, BOT_NAMES.findIndex((n) => !used.has(n))); bots.push(mkBot(k, nextColor())); render(); } }, '+ бот')),
          h('p.small.muted', 'Лёгкий — делает ошибки; Средний — строит кратчайшие пути к маршрутам; Магистральщик — собирает магистрали сквозным экспрессом; Сильный — планирует общую сеть, копит нужные карты, гонится за модулями и бонусами; Эксперт — то же, плюс сравнивает несколько планов, подбирает лучшие наборы маршрутов и перекрывает соперникам ключевые перегоны.'),
          h('p.small.muted', 'Характер (у Сильного и Эксперта): ' + STYLE_OPTS.map(([, n, d]) => `${n} — ${d}`).join('; ') + '. Имя бота можно выбрать из списка или вписать своё.')),
        h('div.panel', h('h2', 'Настройки партии'), form,
          h('button.primary', { onclick: () => { if (!form.valid()) return toast('Выберите ровно 3 цели', 'err'); app.startOffline(me, bots, { ...form.getConfig(), love: getPref('love', '0') === '1' }); } }, 'Начать партию')))));
  };
  render();
  clear(root).append(box);
}
