// Экран партии: поле, рынок карт, рука, маршруты, игроки, журнал. Один и тот же для офлайн, хозяина и гостя.
import { h, clear, fill, toast, modal, confirmBox, plural, copyText } from './dom.js';
import { Board } from './board.js';
import { cardEl, backEl, ticketEl, postcardEl, pdot, routeTipHtml, cityTipHtml } from './cards.js';
import { ticketsDialog, claimDialog, tunnelDialog, discardDialog, swapDialog, fromDiscardDialog, vitrinaDialog, stationDialog, helpDialog, phrasesDialog } from './dialogs.js';
import { ratingDialog } from './rating.js';
import { showResults } from './results.js';
import { langSelect } from './lang.js';
import { tr } from '../i18n.js';
import { cityDialog } from './cityinfo.js';
import { legalFromView, stateFromView } from '../engine/viewstate.js';
import { bestStationUse } from '../engine/scoring.js';
import { components, routeBlock, goalMetric, goalTrail, ownRoutes, neighborCountries, neighborPoints, isSoleLeader } from '../engine/rules.js';
import { smartMove } from '../bots/smart.js';
import { makeRng } from '../engine/rng.js';
import { CARD_TYPES, COLOR_NAMES, RACE_THRESHOLDS } from '../engine/data.js';
import { BOTS, STYLES, resolveStyle } from '../bots/index.js';
import { getPref, setPref, dropSession, clearOffline, patchSession } from '../net/sessions.js';
import { icon } from './icons.js';
import { prefs, settingsDialog } from './prefs.js';
import { fly, bump, splash } from './anim.js';
import { showRules, ruleLink, initRules } from './rules.js';
import { playerColor } from '../net/room.js';

const KIND_ICON = { postcard: 'postcard', draw: 'cards', claim: 'wagon', tickets: 'ticket', keep: 'keep', station: 'station', swap: 'swap', tunnel: 'customs', routeCard: 'question', goal: 'trophy', lastRound: 'clock', over: 'finish', turn: 'arrow', depot: 'depot', warehouse: 'warehouse', raid: 'warehouse', terminus: 'flag', neighbors: 'neighbor', discard: 'cards', give: 'cards', pass: 'pass', chat: 'chat' };
const KIND_RULE = { draw: 'draw', claim: 'scoring', tunnel: 'tunnel', station: 'stations', tickets: 'tickets', keep: 'tickets', goal: 'goals', routeCard: 'm-routecards', lastRound: 'end', over: 'end', depot: 'm-depots', warehouse: 'm-depots', raid: 'm-depots', terminus: 'm-terminus', neighbors: 'm-neighbors', swap: 'swap' };

export class GameScreen {
  constructor(root, app, ctrl, opts = {}) {
    this.root = root; this.app = app; this.M = app.E.M; this.ctrl = ctrl; this.opts = opts;
    this.mode = null; this.selRoute = null; this.hl = []; this.hlPinned = false; this.dlgKey = null;
    this.whTarget = null; this.duelPicks = new Set(); this.sound = getPref('sound', '1') === '1';
    this.waitSince = Date.now(); this.lastWaitKey = ''; this.bubbles = {};
    // показанные события помечаем самим объектом: у гостя опоздавшее событие встаёт в середину журнала,
    // и счёт по позиции показал бы одну карту дважды, а другую — ни разу
    this.seenEv = new WeakSet(ctrl.events);
    this.pend = { seat: {}, hand: {} };
    initRules(this.M);
    this.build();
    this.off = ctrl.on((what) => this.onChange(what));
    this.timer = setInterval(() => this.tick(), 1000);
    this.onChange('view');
  }
  get view() { return this.ctrl.view; }

  build() {
    const r = clear(this.root);
    this.status = h('div.status', 'Загрузка…');
    this.timerEl = h('span.small');
    const top = h('div.topbar',
      h('span.title', 'Чыгунка'),
      this.ctrl.room ? h('button.small', { title: 'Код комнаты — скопировать ссылку-приглашение', onclick: () => copyText(this.app.inviteLink(this.ctrl.room.code)) }, 'Комната ', h('span.code', this.ctrl.room.code)) : h('span.badge', 'без сети'),
      this.status, this.timerEl,
      this.ctrl.say && this.ctrl.mode !== 'local' ? h('button.small.ib', { onclick: () => phrasesDialog(this), title: 'Короткие фразы' }, icon('chat')) : null,
      (this.soundBtn = h('button.small.ib', { onclick: () => this.toggleSound() })),
      langSelect(),
      h('button.small.ib', { onclick: () => settingsDialog(), title: 'Настройки: анимации, подсветка ходов, звук' }, icon('gear')),
      h('button.small.ib', { onclick: () => showRules(null, this.view?.cfg), title: 'Полные правила с примерами' }, icon('book'), ' Правила'),
      (this.resBtn = h('button.small.primary', { style: { display: 'none' }, onclick: () => showResults(this), title: 'Итоговая таблица: очки по статьям, маршруты, цели' }, icon('trophy', null, 15), ' Итоги')),
      h('button.small', { onclick: () => helpDialog(), title: 'Краткая памятка' }, 'Памятка'),
      h('button.small.ib', { onclick: () => ratingDialog(this.ctrl.backendKind || this.ctrl.api?.kind || null), title: 'Рейтинг игроков по всем законченным партиям' }, '🏆'),
      h('button.small', { onclick: () => this.menu() }, 'Меню'));
    this.paintSound();
    this.left = h('div.side.left');
    this.right = h('div.side.right');
    this.bottom = h('div.bottom');
    this.boardBox = h('div.boardwrap');
    this.banner = h('div.modeBanner.hidden');
    r.append(h('div.game', top, this.left, this.boardBox, this.right, this.bottom));
    this.board = new Board(this.boardBox, this.app.svgText, this.app.layout, this.M, {
      route: (rid) => this.clickRoute(rid), city: (cid) => this.clickCity(cid),
      routeTip: (rid) => {
        if (!this.view) return null;
        const b = (this.stationRoutes || []).find((x) => x.route === rid);
        const r = this.M.routes[rid];
        const city = b ? [r.from, r.to].find((c) => (this.view.stationsAt[c] || []).includes(b.seat)) : null;
        return routeTipHtml(this.M, this.view, rid) + (b ? `<br><b>Используется станцией</b> ${this.view.players[b.seat].name}${city ? ' в городе ' + this.M.cities[city].name : ''} (пунктир)` : '') + this.goalDeltaHtml(rid) + this.tunnelHintHtml(rid);
      },
      cityTip: (cid) => (this.view ? cityTipHtml(this.M, this.view, cid) : null),
    });
    this.boardBox.append(this.banner, h('div.zoom',
      h('button', { onclick: () => this.board.zoomAt(1.3), title: 'Крупнее' }, '+'),
      h('button', { onclick: () => this.board.zoomAt(1 / 1.3), title: 'Мельче' }, '−'),
      h('button', { onclick: () => this.board.fit(), title: 'Отдалить до краёв поля' }, '⤢')));
  }

  onChange(what) {
    const v = this.view;
    if (!v) return;
    if (what === 'error' && this.ctrl.lastError) toast(this.ctrl.lastError, 'err');
    if (what === 'rematch' && this.ctrl.rematch) { this.app.followRematch(this, this.ctrl.rematch); return; }
    if (what === 'chat') { const e = this.ctrl.events[this.ctrl.events.length - 1]; if (e?.seat != null) { this.bubbles[e.seat] = { text: e.text.split('«')[1]?.replace('»', '') || '', t: Date.now() }; } }
    if (what === 'status') {
      if (this.ctrl.status === 'conflict') toast('Партия открыта в другой вкладке как хозяин. Эта вкладка остановлена.', 'err', 9000);
      if (this.ctrl.status === 'deleted' && !this.deletedShown) {
        this.deletedShown = true;
        dropSession(this.ctrl.backendKind, this.ctrl.room?.id);
        document.querySelectorAll('.modal-back').forEach((m) => m.remove());
        modal({ title: 'Партия удалена', closable: false, body: h('p', 'Хозяин удалил эту партию. Она убрана из вашего списка.'), buttons: [{ text: 'На главную', primary: true, onClick: (c) => { c(); this.exit(); } }] });
      }
    }
    this.legal = legalFromView(this.M, v);
    const wasMine = this.isMine;
    this.isMine = this.legal.length > 0;
    if (this.isMine && !wasMine) this.notifyTurn();
    const wk = this.app.E.waitingFor ? JSON.stringify([v.turn, v.pending?.seat, v.phase, v.setup?.waiting]) : '';
    if (wk !== this.lastWaitKey) { this.lastWaitKey = wk; this.waitSince = Date.now(); }
    this.render();
    this.playEvents();
    this.autoDialogs();
    if (v.cfg.love) this.board.dedication('Сделано с любовью для Коти ♥');
    if (this.resBtn) this.resBtn.style.display = v.phase === 'over' ? '' : 'none';
    if (v.phase === 'over' && v.result && this.ctrl.room && !this.savedResult) {
      this.savedResult = true;
      patchSession(this.ctrl.backendKind || this.ctrl.api?.kind, this.ctrl.room.id, { result: resultSummary(v) });
      // общий рейтинг: сервер сам берёт итог из состояния партии (хозяин мог ещё не дописать его — повторяем)
      const rec = (n) => this.ctrl.api?.rpc('record_result', { p_room: this.ctrl.room.id }).catch(() => {}).finally(() => { if (n > 0) setTimeout(() => rec(n - 1), 4000); });
      rec(2);
    }
    if (v.phase === 'over' && !this.shownResults) { this.shownResults = true; setTimeout(() => showResults(this), 600); }
  }

  toggleSound() { this.sound = !this.sound; setPref('sound', this.sound ? '1' : '0'); this.paintSound(); toast(this.sound ? 'Звук включён' : 'Звук выключен'); }
  paintSound() {
    this.soundBtn.replaceChildren(icon(this.sound ? 'bell' : 'bellOff'));
    this.soundBtn.classList.toggle('off', !this.sound);
    this.soundBtn.title = tr(this.sound ? 'Звук «ваш ход» включён — нажмите, чтобы выключить' : 'Звук выключен — нажмите, чтобы включить');
  }
  notifyTurn() {
    if (this.sound && navigator.userActivation?.hasBeenActive !== false) {
      try {
        const ac = (this.ac ||= new (window.AudioContext || window.webkitAudioContext)());
        const o = ac.createOscillator(), g = ac.createGain();
        o.frequency.value = 660; o.connect(g); g.connect(ac.destination);
        g.gain.setValueAtTime(0.08, ac.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.35);
        o.start(); o.stop(ac.currentTime + 0.36);
      } catch { /* звук недоступен */ }
    }
  }

  // ---------- отрисовка ----------
  render() {
    const v = this.view; const M = this.M;
    const me = v.me;
    const has = (t) => this.legal.some((a) => a.type === t);
    // статус
    const st = this.statusText();
    this.status.textContent = tr(st.text);
    this.status.className = 'status' + (st.mine ? ' mine' : '');
    document.title = (st.mine ? '● ' : '') + 'Чыгунка';
    // поле
    const can = new Set();
    if (this.isMine && v.ts.drawn === 0 && v.phase === 'play' && !v.pending) for (const a of this.legal) if (a.type === 'claim') can.add(a.route);
    const pick = this.mode ? this.pickableCities() : null;
    this.computeStations();
    this.board.update(v, { can, sel: this.selRoute, hl: this.hl, pickCities: pick, stationRoutes: this.stationRoutes });
    this.renderLeft(); this.renderRight(); this.renderBottom();
    void has;
  }

  statusText() {
    const v = this.view; const me = v.me;
    const name = (s) => this.ctrl.seatsInfo()[s]?.name || v.players[s].name;
    if (v.phase === 'over') return { text: 'Партия окончена' };
    if (this.ctrl.status === 'offline') return { text: 'Нет связи с сервером — повторяем… ' + (this.ctrl.statusText || '') };
    if (this.ctrl.status === 'lost' || this.ctrl.status === 'deleted') return { text: this.ctrl.statusText };
    if (this.ctrl.mode === 'guest' && !this.ctrl.hostOnline && this.ctrl.presenceSeen) return { text: 'Стол хозяина не в сети — партия на паузе' };
    if (v.pending) {
      const p = v.pending;
      if (p.seat === me) return { mine: true, text: { tunnel: 'Погранконтроль: доплатите или откажитесь', keepTickets: 'Выберите, какие маршруты оставить', discard: 'Сбросьте карты' }[p.kind] };
      return { text: `Ждём решения: ${name(p.seat)}${p.kind === 'discard' ? ' (сброс карт)' : p.kind === 'tunnel' ? ' (погранконтроль)' : ' (выбор маршрутов)'}` };
    }
    if (v.phase === 'setup') {
      if (this.legal.some((a) => a.type === 'setupDepot')) return { mine: true, text: 'Поставьте своё пятое депо: щёлкните город на поле' };
      if (this.legal.length) return { mine: true, text: 'Подготовка: выберите стартовые маршруты' };
      const w = [...new Set([...(v.setup.waiting || []), ...(v.setup.depotOrder?.length ? [v.setup.depotOrder[0]] : [])])];
      return { text: 'Подготовка. Ждём: ' + w.map(name).join(', ') };
    }
    const last = v.endAfterTurnNo != null ? ` · последний круг (ещё ${Math.max(0, v.endAfterTurnNo - v.turnNo)} ${plural(Math.max(0, v.endAfterTurnNo - v.turnNo), 'ход', 'хода', 'ходов')})` : '';
    if (v.turn === me) {
      if (v.ts.drawn === 1) return { mine: true, text: 'Возьмите вторую карту' + last };
      if (this.mode === 'station') return { mine: true, text: 'Выберите город для станции' };
      const opts = ['карты', 'перегон'];
      if (this.legal.some((a) => a.type === 'tickets' || a.type === 'ticketRow')) opts.push('маршруты');
      if (this.legal.some((a) => a.type === 'station')) opts.push('станция');
      return { mine: true, text: 'Ваш ход: ' + opts.slice(0, -1).join(', ') + ' или ' + opts[opts.length - 1] + last };
    }
    return { text: `Ходит ${name(v.turn)}` + last };
  }

  renderLeft() {
    queueMicrotask(() => this.hoverCheck());
    const myDone = this.view.me >= 0 && this.view.tickets ? [...this.doneTickets()] : [];
    const myPts = myDone.reduce((a, id) => a + this.M.tickets[id].points, 0);
    const myScore = (track) => h('span.score', { title: `Очки на треке: ${track}. Выполненные маршруты: +${myPts} (${myDone.length} шт.) — видите только вы, начислятся в конце партии. Невыполненные маршруты, цели и бонусы тоже считаются в конце.` },
      track, myPts ? h('small.tix', ` +${myPts}`) : null);
    const v = this.view; const M = this.M; const info = this.ctrl.seatsInfo();
    const waiting = new Set(v.pending ? [v.pending.seat] : v.phase === 'setup' ? v.setup.waiting : [v.turn]);
    const isHost = this.ctrl.mode === 'host';
    const stat = (ic, val, title) => h('span.st', { title }, icon(ic, title, 14), ' ', val);
    const top = Math.max(...v.score);
    const lead = v.phase === 'over' && v.result ? [v.result.order[0]] : top > 0 ? v.score.map((x, i) => (x === top ? i : -1)).filter((i) => i >= 0) : [];
    const botBadge = (lvStyle, s) => {
      const [level, style0 = ''] = String(lvStyle || '').split('.');
      const B = BOTS[level] || { name: 'бот', rank: 0, desc: '' };
      // случайный характер скрыт до конца партии, потом раскрывается
      const hidden = style0 === 'random' && v.phase !== 'over';
      const style = hidden ? '' : style0 === 'random' ? resolveStyle('random', v.seed, s) : style0;
      // «Обычный» хранится как пустая строка — поэтому проверяем наличие ключа, а не истинность
      const S = !hidden && Object.hasOwn(STYLES, style) && (style || style0 === 'random') ? STYLES[style] : null;
      const tip = `Бот «${B.name}»` + (B.rank ? ` — уровень ${B.rank} из 4` : '') + (B.desc ? `: ${B.desc}` : '') + (hidden ? tr('. Характер случайный — откроется в конце партии') : S ? `. Характер «${S.name}»: ${S.desc}` : '');
      const ic = h('span.botlv', { title: tip, 'aria-label': tip }, icon(BOTS[level] ? 'bot_' + level : 'bot', null, 20));
      // после партии характер пишем текстом — подсказку при наведении легко не заметить
      return v.phase === 'over' && S ? [ic, h('small.botstyle', { title: S.desc }, S.name)] : ic;
    };
    const wonGoals = (s) => (v.phase === 'over' && v.result ? v.result.rows[s].goals.map((g) => ({ G: M.goals[g.id], pts: g.points, shared: g.shared || 1 })) : v.goals.open.filter((g) => v.goals.race[g] === s).map((g) => ({ G: M.goals[g], pts: M.goals[g].points, shared: 1 })));
    const pls = h('div.players', v.players.map((p, s) => {
      const si = info[s] || {};
      const bot = si.kind === 'bot' || (si.kind == null && p.bot);
      if (bot && !si.level) si.level = p.bot || 'medium';
      const online = bot || this.ctrl.mode === 'local' || this.ctrl.online.has(s);
      const bubble = this.bubbles[s] && Date.now() - this.bubbles[s].t < 6000 ? h('span.bubble', this.bubbles[s].text) : null;
      const ch = v.chain[s];
      const stats = [
        stat('wagon', v.trains[s], 'Вагонов осталось. Когда у кого-то останется 2 или меньше — последний круг'),
        stat('cards', Math.max(0, v.handCounts[s] - (this.pend.seat[s] || 0)), 'Карт составов в руке'),
        stat('ticket', v.ticketCounts[s], 'Маршрутов (какие — видно только владельцу)'),
        v.cfg.stations > 0 ? stat('station', v.stationsLeft[s], 'Станций осталось; неиспользованная в конце даёт +3') : null,
        (() => { const tk = Object.entries(v.terminus || {}).filter(([, x]) => x === s).map(([c]) => M.cities[c].name); return tk.length ? h('span.st', { title: `Жетоны конечных станций (по 3 очка в конце): ${tk.join(', ')}` }, h('span.tokdot', { style: { background: playerColor(p.color) } }), ' ', tk.length) : null; })(),
        v.cfg.modules.tourism ? (v.pcWon ? stat('postcard', `${v.pcWon[s].length}·+${v.pcWon[s].reduce((a, id) => a + M.postcards[id].points, 0)}`, 'Взято открыток в гонке и их очки') : stat('postcard', v.postcardCounts[s], 'Туристических открыток')) : null,
        v.cfg.modules.routeCards && v.routeCardCounts[s] ? stat('question', v.routeCardCounts[s], 'Путевых карт на руке') : null,
        v.cfg.modules.depots ? stat('warehouse', v.warehouseCounts[s], 'Карт на складе игрока (1921)') : null,
        v.cfg.modules.depots ? stat('depot', v.depotsHome[s], 'Депо у склада: больше всех в конце — +10') : null,
        ch && ch.routes?.length > 1 ? stat('express', `${ch.len} ваг.`, `Сквозной экспресс: цепочка ${ch.len} вагонов. Продолжите следующим ходом тем же цветом`) : null,
      ];
      const hostBtns = isHost && s !== v.me ? (bot
        ? h('button.link.small', { onclick: async () => { if (await confirmBox('Вернуть место', `Отдать место «${si.name}» человеку? Игрок вернётся по своему коду возврата.`)) this.ctrl.giveBack(s); } }, 'вернуть человеку')
        : !online ? h('button.link.small', { onclick: () => this.replaceDialog(s) }, 'заменить ботом') : null) : null;
      return h('div.pl' + (waiting.has(s) && v.phase !== 'over' ? '.turn' : ''), { 'data-seat': s, style: { '--pc': playerColor(p.color) } },
        h('div.nm', h('span.on' + (online ? '.yes' : ''), { title: online ? 'в сети' : 'не в сети' }), pdot(p.color), si.name || p.name,
          bot ? botBadge(si.level, s) : null,
          lead.includes(s) ? h('span.crown', { title: v.phase === 'over' ? 'Победитель' : (lead.length > 1 ? 'Делит лидерство по очкам на треке' : 'Лидер по очкам на треке') + ' (маршруты, цели и бонусы считаются в конце)' }, '♛') : null,
          s === v.me ? h('span.badge.gold', 'вы') : null,
          s === v.me && v.phase !== 'over' ? myScore(v.score[s]) : h('span.score', { title: 'Очки на треке: перегоны, сквозной экспресс, электрификация. Маршруты, цели и бонусы добавятся в конце партии' }, v.score[s])),
        h('div.stats', stats),
        wonGoals(s).length ? h('div.wongoals', wonGoals(s).map(({ G, pts, shared }) => h('span.wongoal', { title: `Цель выполнена: «${G.name}» — +${pts} очк. (${(v.cfg.duelOn || v.cfg.goalRace) ? G.race : G.rule})` + (shared > 1 ? tr(`. Ничья: ${G.points} очк. поделены на ${shared}`) : '') }, icon('trophy', null, 14), ' ', G.name, h('b', ` +${pts}`)))) : null,
        hostBtns, bubble);
    }));
    const goals = v.goals.open.map((g) => {
      const G = M.goals[g]; const won = v.goals.race[g];
      let fx = [];
      const trail = v.players[v.me] ? (() => { try { return goalTrail(M, v, v.me, g); } catch { return null; } })() : null;
      const leave = () => { fx.forEach((f) => f?.stop()); fx = []; };
      const enter = () => { this.hoverMark(leave); fx = (trail?.routes || []).map((rid) => this.board.flashRoute(rid, playerColor(v.players[v.me].color), null, Infinity, 'pulse')); };
      return h('div.goal' + (won != null ? '.won' : ''), { title: this.goalProgress(g), onmouseenter: enter, onmouseleave: () => this.hoverEnd() }, icon('goal', null, 14), ' ', h('b', G.name), ` · ${G.points} очк. `, ruleLink('goals', 'Цели в правилах'),
        h('div.small', (v.cfg.duelOn || v.cfg.goalRace) ? `Гонка: ${G.race}` : G.rule), won != null ? h('div.small', '✓ ', v.players[won].name) : this.goalMine(g));
    });
    const hidden = v.goals.total - v.goals.open.length;
    this.logEl = h('div.log', this.ctrl.events.slice(-150).map((e) => this.logLine(e)));
    fill(this.left, h('h4', 'Игроки'), pls,
      v.goals.total ? h('h4', 'Цели') : null, ...goals, hidden > 0 ? h('div.small.muted', 'Третья цель откроется, когда у кого-то останется 15 вагонов') : null,
      this.neighborsBlock(),
      h('h4', 'Журнал ', h('span.small.muted', '— наведите на строку, чтобы увидеть ход на поле')), this.logEl);
    this.logEl.scrollTop = this.logEl.scrollHeight;
  }

  /** Строка журнала: пиктограмма действия, цвет игрока, цветные карты, подсветка на поле при наведении. */
  logLine(e) {
    const v = this.view; const M = this.M;
    const priv = e.vis !== undefined && e.vis !== 'all';
    const cls = e.kind === 'turn' ? '.turn' : e.kind === 'chat' ? '.chat' : priv ? '.priv' : '';
    const pc = e.seat != null && v.players[e.seat] ? playerColor(v.players[e.seat].color) : null;
    const chips = [];
    const cardChip = (c) => h('span.cchip' + (c === 'loco' ? '.loco' : ''), { style: c === 'loco' ? {} : { background: M.colors[c] }, title: c === 'loco' ? 'Локомотив' : '' });
    if (e.card) chips.push(cardChip(e.card));
    for (const c of e.cards || []) chips.push(cardChip(c));
    if (e.kind === 'claim' && e.pay) { for (let i = 0; i < Math.min(e.pay.n, 6); i++) chips.push(cardChip(e.pay.color)); for (let i = 0; i < Math.min(e.pay.loco, 4); i++) chips.push(cardChip('loco')); }
    let title = '';
    if (e.kind === 'claim' && e.pts) {
      title = `${e.pts.len} ${plural(e.pts.len, 'вагон', 'вагона', 'вагонов')} — ${e.pts.base} очк.` + (e.pts.chain ? `; сквозной экспресс (${e.pts.chainLen} ваг.): +${e.pts.chain}` : '') + (e.pts.elec ? '; электрификация: +1' : '');
    }
    const rule = KIND_RULE[e.kind] ? ruleLink(e.kind === 'claim' && e.pts?.chain ? 'chain' : KIND_RULE[e.kind], 'Что это значит — в правилах') : null;
    const line = h('div.le' + cls, { title, style: pc ? { '--pc': pc } : {} },
      KIND_ICON[e.kind] ? icon(KIND_ICON[e.kind], null, 14) : h('span.ico'), pc && e.kind !== 'turn' ? h('span.lbar') : null,
      h('span.lt', e.text), chips.length ? h('span.chips', chips) : null, rule);
    if (e.route || e.city) {
      line.classList.add('hov');
      let fx = null;
      line.addEventListener('mouseenter', () => {
        const col = pc || '#FFB300';
        this.hoverMark(() => { fx?.stop(); fx = null; });
        fx = e.route ? this.board.flashRoute(e.route, col, null, Infinity, 'pulse') : this.board.flashCity(e.city, col, null, Infinity, 'pulse');
      });
      line.addEventListener('mouseleave', () => this.hoverEnd());
      line.addEventListener('click', () => {
        const r = e.route ? M.routes[e.route] : null;
        this.board.focus(r ? [r.from, r.to] : [e.city]);
      });
    }
    else if (e.tickets?.length) {   // маршруты (билеты): подсветить их города на поле
      const cities = [...new Set(e.tickets.filter((t) => M.tickets[t]).flatMap((t) => [M.tickets[t].from, M.tickets[t].to]))];
      if (cities.length) {
        line.classList.add('hov');
        line.addEventListener('mouseenter', () => this.hoverHl(cities));
        line.addEventListener('mouseleave', () => this.hoverEnd());
        line.addEventListener('click', () => this.board.focus(cities));
      }
    }
    return line;
  }

  /** Новые события: анимации карт и подсветка ходов соперников на поле. */
  playEvents() {
    const evs = this.ctrl.events;
    const fresh = evs.filter((e) => e && typeof e === 'object' && !this.seenEv.has(e));
    for (const e of fresh) this.seenEv.add(e);
    if (!fresh.length || fresh.length > 14) return; // при загрузке истории не анимируем
    const v = this.view; const me = v.me; const M = this.M;
    const name = (s) => this.ctrl.seatsInfo()[s]?.name || v.players[s]?.name || '';
    const col = (s) => (v.players[s] ? playerColor(v.players[s].color) : '#FFB300');
    const panel = (s) => this.left.querySelector(`.pl[data-seat="${s}"]`);
    const handZone = () => this.bottom.querySelector('.hand') || this.bottom;
    const market = () => this.right.querySelector('.market');
    const deckEl = () => this.right.querySelector('.card.back');
    const sec = prefs.flashSec; const mode = prefs.flashMode;
    let d = 0, rcDelay = 0, held = false;
    // карты летят строго по очереди, даже если пришли одним пакетом или следующий ход сделан до конца анимации:
    // иначе две карты накладываются друг на друга и выглядят как одна
    const ms = prefs.animMs;
    const slotDelay = (gap) => {
      const now = performance.now();
      const start = Math.max(now + d, this.cardClock || 0);
      this.cardClock = start + gap;
      return Math.round(start - now);
    };
    // карта ещё летит — счётчики (у игрока и в своей руке) показывают прежнее число и растут, когда карта долетела
    const hold = (s, c) => {
      if (!prefs.animMs || s == null) return () => {};
      this.pend.seat[s] = (this.pend.seat[s] || 0) + 1;
      if (s === me && c) this.pend.hand[c] = (this.pend.hand[c] || 0) + 1;
      held = true;
      let done = false;
      const release = () => {
        if (done) return; done = true;
        this.pend.seat[s] = Math.max(0, (this.pend.seat[s] || 0) - 1);
        if (s === me && c) this.pend.hand[c] = Math.max(0, (this.pend.hand[c] || 0) - 1);
        if (this.view) { this.renderLeft(); this.renderBottom(); }
      };
      setTimeout(release, 9000);
      return release;
    };
    // важные сообщения — крупно по центру поля
    const announce = (title, text, cls = '') => {
      splash(h('div.big-msg' + cls, h('div.bm-title', title), text ? h('div.bm-text', text) : null), this.boardBox, null, { delay: rcDelay, hold: 3200 });
      rcDelay += 3900;
    };
    for (const e of fresh) {
      const s = e.seat;
      const mine = s === me;
      // путевая карта: крупная карточка по центру поля, затем улетает к игроку
      if (e.kind === 'routeCard' && s != null && !e.void && (e.id || !mine)) {
        const ev = e.id ? M.events[e.id] : null;
        const KIND = { keep: 'остаётся в руке — сыграйте, когда нужно', leader: 'бьёт лидера', all: 'действует на всех', self: 'срабатывает сразу' };
        const card = h('div.rc-splash' + (ev ? '.k-' + ev.kind : '.k-hidden'), { style: { '--pc': col(s) } },
          h('div.rc-top', icon('question', null, 22), ' Путевая карта'),
          h('div.rc-who', mine ? 'Вы получили' : name(s)),
          ev ? [h('div.rc-name', ev.name), h('div.rc-text', ev.text), h('div.rc-kind', KIND[ev.kind])] : [h('div.rc-name', '?'), h('div.rc-text', 'Карта остаётся у игрока в руке')]);
        splash(card, this.boardBox, mine ? this.bottom.querySelector('.rcards') || this.bottom : panel(s), { delay: rcDelay, hold: ev ? 2800 : 1400 });
        rcDelay += ev ? 3400 : 2000;
      }
      if (e.kind === 'draw') {
        if (e.source === 'up' && e.card) {
          const slot = market()?.children[e.index ?? 0];
          const target = mine ? handZone() : panel(s);
          const rel = hold(s, e.card);
          fly(cardEl(M, e.card), slot, target, { delay: slotDelay(ms * 0.7) }).then(() => { rel(); bump(mine ? handZone() : panel(s)); });
        } else if (e.source === 'up' && e.cards) {
          e.cards.forEach((c, i) => { const rel = hold(s, c); fly(cardEl(M, c), market()?.children[i], mine ? handZone() : panel(s), { delay: slotDelay(ms * 0.5) }).then(rel); });
        } else if (e.source === 'deck' && e.own && mine) {
          const rel = hold(s, e.card);
          const hd = Math.round(ms * 0.8);
          fly(cardEl(M, e.card), deckEl(), handZone(), { delay: slotDelay(hd + ms * 0.6), hold: hd }).then(() => { rel(); bump(handZone()); });
        } else if (e.source === 'deck' && !mine && !e.own) {
          const rel = hold(s, null);
          fly(backEl(''), deckEl(), panel(s), { delay: slotDelay(ms * 0.7) }).then(() => { rel(); bump(panel(s)); });
        }
      } else if (e.kind === 'postcard' && e.won && e.city && s != null) {
        this.board.flashCity(e.city, col(s), `${name(s)}: открытка +${e.points}`, sec || 4, mode === 'pulse' ? 'label' : mode || 'label');
      } else if (e.kind === 'claim' && e.route) {
        const to = this.board.screenPoint('route', e.route);
        const from = mine ? handZone() : panel(s);
        const cards = [...Array(Math.min(e.pay?.n || 0, 4)).fill(e.pay?.color), ...Array(Math.min(e.pay?.loco || 0, 2)).fill('loco')].filter(Boolean);
        cards.forEach((c, i) => fly(cardEl(M, c), from, to, { delay: d + i * 90, scaleTo: 0.3 }));
        const total = (e.pts?.base || 0) + (e.pts?.chain || 0) + (e.pts?.elec || 0);
        if (!mine) this.board.flashRoute(e.route, col(s), `${name(s)}: +${total}${e.pts?.chain ? ' экспресс' : ''}`, sec, mode);
        else if (sec) this.board.flashRoute(e.route, col(s), `+${total}`, Math.min(2, sec), 'label');
      } else if (e.kind === 'station' && e.city) {
        const to = this.board.screenPoint('city', e.city);
        fly(h('span.flyico', icon('station', null, 26)), mine ? handZone() : panel(s), to, { delay: d, scaleTo: 0.8 });
        if (!mine) this.board.flashCity(e.city, col(s), `${name(s)}: станция`, sec, mode);
      } else if ((e.kind === 'depot') && e.city && !mine) {
        this.board.flashCity(e.city, col(s), `${name(s)}: депо`, sec, mode);
      } else if (e.kind === 'tunnel' && e.route && !e.declined && !mine) {
        this.board.flashRoute(e.route, col(s), `${name(s)}: погранконтроль`, Math.min(sec, 4), mode === 'all' ? 'label' : mode);
      } else if (e.kind === 'tickets') {
        const src = this.right.querySelector('.tdeck') || deckEl();
        fly(h('span.flyico', icon('ticket', null, 28)), src, mine ? this.bottom.querySelector('.tlist') || this.bottom : panel(s), { delay: d });
      } else if (e.kind === 'turn' && s != null) {
        setTimeout(() => bump(panel(s)), d + 200);
      } else if (e.kind === 'lastRound') {
        announce('Последний круг!', e.text, '.warn');
      } else if (e.kind === 'goal') {
        announce(e.seat != null ? 'Цель выполнена!' : 'Открыта третья цель', e.text);
      }
    }
    if (held) { this.renderLeft(); this.renderBottom(); }
  }

  renderRight() {
    queueMicrotask(() => this.hoverCheck());
    const v = this.view; const M = this.M; const me = v.me;
    const draws = this.legal.filter((a) => a.type === 'draw');
    const canUp = (i) => draws.some((a) => a.source === 'up' && a.index === i);
    const canDeck = draws.some((a) => a.source === 'deck');
    const R = clear(this.right);
    if (v.pcRow) {   // «Гонка за открытками»: открытый ряд — забирает первый, кто коснётся города
      R.append(h('h4', 'Гонка за открытками ', h('span.small.muted', `· в колоде ${v.postcardDeckCount ?? ''}`)),
        h('div.pcards.pcrow', v.pcRow.map((id) => { const el = postcardEl(M, id, { onenter: () => this.hoverHl([M.postcards[id].city]), onleave: () => this.hoverEnd() }); el.title = tr(`Первый, чья сеть или станция коснётся города ${M.cities[M.postcards[id].city].name}, получит ${M.postcards[id].points} очк.`); el.addEventListener('dblclick', () => cityDialog(this, M.postcards[id].city)); return el; })),
        !v.pcRow.length ? h('div.small.muted', 'Открытки закончились') : '',
        (() => {   // кто что уже взял: видно, куда ушли открытки и сколько очков они дали
          const won = (v.pcWon || []).map((ids, s) => ({ s, ids })).filter((x) => x.ids.length);
          const taken = won.reduce((a, x) => a + x.ids.length, 0);
          const total = v.cfg.pcRaceDeck || 2 * v.n + 2;
          const gone = Math.max(0, total - taken - v.pcRow.length - (v.postcardDeckCount || 0));
          return h('div.pcwon-list.small',
            h('div.muted', `Всего в партии: ${total} (2 × игроков + 2). Открыто: ${v.pcRow.length}, в колоде: ${v.postcardDeckCount || 0}, взято: ${taken}`,
              gone ? `, ушло в сброс: ${gone} — их город к моменту выкладки уже был в чьей-то сети` : '', '. Тайных открыток в этом режиме нет.'),
            won.map(({ s, ids }) => h('div.pcw', { style: { '--pc': playerColor(v.players[s].color) } }, h('span.dot', { style: { background: playerColor(v.players[s].color) } }), ' ', h('b', v.players[s].name), ': ',
              ids.map((id, i) => h('span.pcw-it', { onmouseenter: () => this.hoverHl([M.postcards[id].city]), onmouseleave: () => this.hoverEnd() }, (i ? ', ' : '') + `${M.cities[M.postcards[id].city].name} ${M.postcards[id].points}`)),
              h('b', ` = ${ids.reduce((a, id) => a + M.postcards[id].points, 0)}`))));
        })());
    }
    R.append(h('h4', 'Открытые карты'));
    R.append(h('div.market', v.faceUp.map((c, i) => cardEl(M, c, { off: !canUp(i), onclick: () => this.draw({ source: 'up', index: i }) })),
      backEl(`Колода\n${v.deckCount}`, { off: !canDeck, onclick: () => this.draw({ source: 'deck' }), title: 'Взять карту вслепую' })));
    if (v.cfg.modules.depots && v.phase === 'play') {
      if (this.whTarget == null) this.whTarget = me;
      R.append(h('label.small.row', 'Из колоды — сначала карту на склад:', h('select', { onchange: (e) => { this.whTarget = Number(e.target.value); } },
        v.players.map((p, s) => h('option', { value: s, selected: s === this.whTarget }, `${p.name} (${v.warehouseCounts[s]})`)))));
    }
    R.append(h('div.small.muted.tdeck', `Сброс: ${v.discardCount} · маршрутов в колоде: ${v.ticketDeckCount}` + (v.cfg.modules.routeCards ? ` · путевых карт: ${v.routeCardDeckCount}` : '')));
    if (v.cfg.duelOn && v.ticketRow.length) {
      const can = this.legal.some((a) => a.type === 'ticketRow');
      R.append(h('h4', 'Открытые маршруты (дуэль)'), h('div.tlist', v.ticketRow.map((id, i) => ticketEl(M, id, {
        sel: this.duelPicks.has(i), onenter: () => this.hoverHl([M.tickets[id].from, M.tickets[id].to]), onleave: () => this.hoverEnd(),
        onclick: () => { if (!can) return; this.duelPicks.has(i) ? this.duelPicks.delete(i) : this.duelPicks.size < 2 && this.duelPicks.add(i); this.render(); },
      }))), h('button', { disabled: !can || !this.duelPicks.size, onclick: () => { const p = [...this.duelPicks]; this.duelPicks.clear(); this.act({ type: 'ticketRow', picks: p }); } }, `Взять выбранные (${this.duelPicks.size})`));
    }
    const has = (t) => this.legal.find((a) => a.type === t);
    const st = has('station');
    const hintsOn = getPref('hints', '1') === '1';
    R.append(h('h4', 'Действия', hintsOn && this.legal.length && v.phase === 'play' && !v.pending ? h('button.small.hintbtn', { onclick: () => this.hint(), title: 'Что сделал бы на вашем месте бот «Эксперт» (выключается в настройках)' }, '💡 Подсказка') : null), h('div.acts',
      h('button', { disabled: !has('tickets'), onclick: () => this.act({ type: 'tickets' }), title: 'Взять 3 маршрута, оставить хотя бы 1 (весь ход)' }, icon('ticket'), ' Взять маршруты'),
      v.cfg.stations > 0 ? h('button', { disabled: !st, onclick: () => this.setMode('station'), title: st ? `Станция стоит ${st.cost} карт(ы) одного цвета; в конце позволяет использовать один чужой перегон из города` : 'Станций не осталось' }, icon('station'), ` Станция${st ? ` (${st.cost})` : ''}`) : null,
      h('button', { disabled: !has('swap'), onclick: () => swapDialog(this), title: 'Сбросить 1–5 карт и взять столько же из колоды (весь ход)' }, icon('swap'), ' Сменить состав'),
      v.cfg.modules.depots ? h('button', { disabled: !has('placeDepot'), onclick: () => this.setMode('depot'), title: 'Бесплатно поставить депо со склада в город без депо (ход продолжается)' }, icon('depot'), ' Поставить депо') : null,
      has('vitrina') ? h('button', { onclick: () => vitrinaDialog(this) }, '«Витрина»') : null,
      has('fromDiscard') ? h('button', { onclick: () => fromDiscardDialog(this) }, '«Со склада»') : null,
      has('pass') ? h('button', { onclick: () => this.act({ type: 'pass' }) }, v.endAfterTurnNo != null ? 'Пропустить последний ход' : 'Пропустить ход') : null));
    if (this.ctrl.mode === 'local' && this.ctrl.seatsInfo().some((x) => x.kind === 'bot')) R.append(h('label.row.small', h('input', { type: 'checkbox', checked: this.ctrl.fast, onchange: (e) => this.ctrl.setFast(e.target.checked) }), 'Боты ходят быстро'));
    if (v.endAfterTurnNo != null && v.phase !== 'over') R.append(h('div.banner.last', 'Последний круг!'));
    if (this.ctrl.mode === 'guest' && this.ctrl.presenceSeen && !this.ctrl.hostOnline && v.phase !== 'over') R.append(h('div.banner.warn', 'Хозяин не в сети. Ходы сохранятся и будут обработаны, когда он вернётся.'));
    if (this.ctrl.mode !== 'local' && this.ctrl.returnCode) R.append(h('div.small.muted', 'Ваш код возврата: ', h('span.code', this.ctrl.returnCode), ' ', h('button.link.small', { onclick: () => copyText(this.ctrl.returnCode) }, 'копировать')));
  }

  renderBottom() {
    queueMicrotask(() => this.hoverCheck());
    const v = this.view; const M = this.M; const me = v.me;
    const B = clear(this.bottom);
    if (me < 0 || !v.hand) return;
    B.append(h('div.handbox', h('h4', 'Ваши карты'), h('div.hand', CARD_TYPES.filter((c) => v.hand[c] - (this.pend.hand[c] || 0) > 0).map((c) => cardEl(M, c, { n: v.hand[c] - (this.pend.hand[c] || 0), title: `${c === 'loco' ? 'Локомотив — заменяет любой цвет' : COLOR_NAMES[c] + ' — для перегонов этого цвета и серых'}: ${v.hand[c]} шт.` })), !CARD_TYPES.some((c) => v.hand[c] > 0) ? h('span.muted.small', 'пусто') : null)));
    const done = this.doneTickets();
    const helped = this.stationHelped();
    const tix = v.tickets[me] || [];
    const blocked = v.phase === 'play' ? this.blockedTickets(done) : new Map();
    B.append(h('div', h('h4', `Маршруты (${done.size}/${tix.length})`), h('div.tlist', tix.map((id) => {
      const t = M.tickets[id];
      const risk = !done.has(id) && v.phase === 'play' ? blocked.get(id) : null;
      const warn = risk ? h('span.tkwarn', { title: risk.via ? `Маршрут заблокирован: без станции его уже не построить. Спасти можно станцией: поставьте её в городе ${M.cities[risk.via.city].name} и используйте чужой перегон ${M.cities[risk.via.route.from].name} — ${M.cities[risk.via.route.to].name}` : 'Маршрут невозможен: его не построить даже со станцией — в конце он вычтется' }, risk.via ? ' ⚠🏠' : ' ⚠') : null;
      const el = ticketEl(M, id, { done: done.has(id), extra: helped.has(id) ? h('span.small', { title: 'Выполнен с помощью станции (чужой перегон отмечен пунктиром на поле)' }, ' 🏠') : warn, onenter: () => this.hoverHl([t.from, t.to]), onleave: () => this.hoverEnd(), onclick: () => this.board.focus([t.from, t.to]) });
      if (risk) el.classList.add('blocked');
      return el;
    }))));
    // маршрут только что стал невыполнимым — предупредить один раз
    for (const [id, risk] of blocked) {
      if (done.has(id) || (this.warned ||= new Set()).has(id)) continue;
      this.warned.add(id);
      if (this.warnReady) toast(`⚠ Маршрут ${M.cities[M.tickets[id].from].name} — ${M.cities[M.tickets[id].to].name} ` + (risk.via ? `заблокирован. Спасти можно станцией в городе ${M.cities[risk.via.city].name}` : 'невозможен'), 'err', 7000);
    }
    this.warnReady = true;
    if (v.cfg.modules.tourism && v.pcWon) {   // «Гонка за открытками»: взятые открытки
      const won = v.pcWon[me] || [];
      if (won.length) B.append(h('div.pczone', h('h4', `Открытки (${won.length}) · +${won.reduce((a, id) => a + M.postcards[id].points, 0)}`),
        h('div.pcards', won.map((id) => postcardEl(M, id, { done: true, onenter: () => this.hoverHl([M.postcards[id].city]), onleave: () => this.hoverEnd() })))));
    } else if (v.cfg.modules.tourism) {
      const pcs = v.postcards[me] || [];
      const mk = (id, done) => { const el = postcardEl(M, id, { done, onenter: () => this.hoverHl([M.postcards[id].city]), onleave: () => this.hoverEnd() }); el.addEventListener('dblclick', () => cityDialog(this, M.postcards[id].city)); return el; };
      const closed = pcs.filter((id) => this.touches(M.postcards[id].city)), open = pcs.filter((id) => !closed.includes(id));
      // мало места — выполненные открытки складываются в пачку (щелчок раскрывает)
      const pile = closed.length > 1 && pcs.length > 4 && !this.pcOpen;
      const pts = (ids) => ids.reduce((a, id) => a + M.postcards[id].points, 0);
      B.append(h('div.pczone', h('h4', `Открытки (${closed.length}/${pcs.length})`),
        h('div.pcards', open.map((id) => mk(id, false)), pile ? null : closed.map((id) => mk(id, true))),
        pile ? h('div.pcstack', { title: `Выполненные открытки: ${closed.length} шт., +${pts(closed)} очк. Щёлкните, чтобы развернуть`, onclick: () => { this.pcOpen = true; this.renderBottom(); } },
          closed.slice(0, 5).map((id) => mk(id, true)), h('span.pccount', `✓ ${closed.length} · +${pts(closed)}`)) : null,
        this.pcOpen && closed.length > 1 && pcs.length > 4 ? h('button.link.small', { onclick: () => { this.pcOpen = false; this.renderBottom(); } }, 'свернуть выполненные') : null));
    }
    const rc = v.routeCards[me] || [];
    if (v.cfg.modules.routeCards && (rc.length || ((v.routeCardsUsed || [])[me] || []).length)) {   // нет путевых карт — блок не показываем
      const used = (v.routeCardsUsed || [])[me] || [];
      const KIND = { keep: 'в руку', leader: 'бьёт лидера', all: 'всем', self: 'себе' };
      B.append(h('div.rcards', h('h4', 'Путевые карты'), h('div.tlist',
        rc.map((id) => h('div.ticket.rcard', { title: `${M.events[id].text}. Карта у вас в руке — сыграйте, когда нужно` }, icon('question', null, 14), ' ', M.events[id].name)),
        used.map((id) => h('div.ticket.rcard.used', { title: `Сыграна (${KIND[M.events[id].kind]}): ${M.events[id].text}` }, icon('question', null, 14), ' ', M.events[id].name, h('span.pts', '✓'))),
        !rc.length && !used.length ? h('span.muted.small', 'нет') : null)));
    }
    // предупреждения путевых карт — под картами в руке, а не отдельной колонкой (иначе рука сжимается в 3 ряда)
    const flags = v.flags[me] || {};
    const f = [];
    if (flags.blindOnly != null) f.push('«Скот на путях»: в следующий ход карты только из колоды');
    if (flags.extraCard) f.push('«Выгиб рельсов»: следующий перегон дороже на 1 карту');
    if (f.length) B.querySelector('.handbox')?.append(h('div.banner.warn.handwarn', f.map((x) => h('div', x))));
  }

  /** Станции: какой чужой перегон каждая «берёт». Свои — лучший выбор сейчас; после конца партии — у всех. */
  computeStations() {
    const v = this.view; const M = this.M;
    this.stationRoutes = []; this.myNet = null;
    if (v.phase === 'over' && v.result) {
      for (const r of v.result.rows) (r.stationRoutes?.routes || []).forEach((rid) => { if (rid) this.stationRoutes.push({ route: rid, seat: r.seat }); });
    }
    if (v.me < 0) return;
    const own = Object.keys(v.claims).filter((r) => v.claims[r] === v.me).map((r) => M.routes[r]);
    const mine = Object.keys(v.stationsAt || {}).some((c) => v.stationsAt[c].includes(v.me));
    if (!mine) { this.myNet = own; this.stationPick = null; return; }
    try {
      const plan = bestStationUse(M, stateFromView(v), v.me);
      this.myNet = plan.net; this.stationPick = plan;
      if (v.phase !== 'over') plan.routes.forEach((rid) => { if (rid) this.stationRoutes.push({ route: rid, seat: v.me }); });
    } catch (err) { console.warn(err); this.myNet = own; }
  }
  /** Маршруты, до которых уже не дотянуться: путь перекрыт чужими перегонами. via — чем спасти станцией (если станции остались). */
  blockedTickets(done) {
    const v = this.view; const M = this.M; const me = v.me;
    const st = stateFromView(v);
    const free = (r) => v.claims[r.id] === me || (v.claims[r.id] == null && !v.removed?.[r.id] && !routeBlock(M, st, me, r));
    const out = new Map();
    const reach = (a, b, jump) => {   // jump — разрешить один чужой перегон (станция)
      const seen = new Map([[a + '|0', null]]); const q = [[a, 0]];
      while (q.length) {
        const [u, j] = q.shift();
        if (u === b) { let k = u + '|' + j, via = null; while (seen.get(k)) { const p = seen.get(k); if (p.via) via = p.via; k = p.k; } return { via }; }
        for (const r of M.adj[u]) {
          const o = M.other(r, u);
          if (free(r)) { const k = o + '|' + j; if (!seen.has(k)) { seen.set(k, { k: u + '|' + j }); q.push([o, j]); } }
          else if (jump && j === 0 && v.claims[r.id] != null && v.claims[r.id] !== me) { const k = o + '|1'; if (!seen.has(k)) { seen.set(k, { k: u + '|0', via: { route: r, city: u } }); q.push([o, 1]); } }
        }
      }
      return null;
    };
    for (const id of v.tickets[me] || []) {
      if (done.has(id)) continue;
      const t = M.tickets[id];
      if (reach(t.from, t.to, false)) continue;
      const res = v.stationsLeft[me] > 0 ? reach(t.from, t.to, true) : null;
      out.set(id, { via: res?.via || null });
    }
    return out;
  }
  /** Прогресс по цели для подсказки при наведении: сколько уже набрал каждый игрок (чужие маршруты и открытки скрыты). */
  goalProgress(gid) {
    const v = this.view; const M = this.M;
    const unit = { g_express: 'ваг. подряд', g_ring: 'ваг. по окружной', g_globe: 'маршр. выполнено', g_tourist: 'откр. выполнено', g_local: 'городов в сети', g_capital: 'перег. из Минска', g_border: 'перег. через границу', g_polesie: 'ваг. у Полесья', g_vilnius: 'перег. в Вильнюс' }[gid] || '';
    const need = (v.cfg.duelOn || v.cfg.goalRace) ? RACE_THRESHOLDS[gid] : null;
    const rows = v.players.map((p, s) => {
      if ((gid === 'g_globe' && !v.tickets[s]) || (gid === 'g_tourist' && !v.postcards[s])) return tr(`${p.name}: скрыто`);
      let x = '?';
      try { x = goalMetric(M, v, s, gid); } catch { /* нет данных */ }
      return `${p.name}${s === v.me ? ' ' + tr('(вы)') : ''}: ${x}${need ? ' ' + tr(`из ${need}`) : ''}`;
    });
    let out = tr(`Сейчас (${tr(unit)}):`) + '\n' + rows.join('\n');
    const trail = v.players[v.me] ? (() => { try { return goalTrail(M, v, v.me, gid); } catch { return null; } })() : null;
    if (trail?.routes.length) out += '\n\n' + tr(`Ваш засчитанный путь (${trail.len} ваг.):`) + '\n' + this.trailText(trail.routes) + '\n' + tr('Наведите — путь подсветится на поле.');
    return out;
  }
  /** Цепочка городов пути: Минск → Молодечно → Лида. */
  trailText(rids) {
    const M = this.M; const rs = rids.map((id) => M.routes[id]);
    if (!rs.length) return '';
    const a = rs[0], b = rs[1];
    let cur = b && (a.from === b.from || a.from === b.to) ? a.to : a.from;
    const cities = [cur];
    for (const r of rs) { cur = M.other(r, cur); cities.push(cur); }
    return cities.map((c) => M.cities[c].name).join(' → ');
  }
  /** Строка под целью: сколько у вас сейчас и у лучшего соперника. */
  goalMine(gid) {
    const v = this.view; const M = this.M;
    if (!v.players[v.me] || v.phase === 'over') return null;
    const val = (s) => { try { return goalMetric(M, v, s, gid); } catch { return null; } };
    const mine = val(v.me);
    if (mine == null) return null;
    const need = (v.cfg.duelOn || v.cfg.goalRace) ? RACE_THRESHOLDS[gid] : null;
    const others = ['g_globe', 'g_tourist'].includes(gid) ? [] : v.players.map((_, s) => s).filter((s) => s !== v.me).map((s) => [s, val(s)]).filter(([, x]) => x != null);
    const top = others.sort((x, y) => y[1] - x[1])[0];
    return h('div.small.goalmine', tr(`У вас: ${mine}`) + (need ? ' ' + tr(`из ${need}`) : '') + (top ? ' ' + tr(`· лучший соперник: ${v.players[top[0]].name} ${top[1]}`) : ''));
  }
  /** «Соседи»: какие страны уже соединены, какие задеты сетью, сколько это стоит и сколько даст следующая. */
  neighborsInfo(s, claims = this.view.claims) {
    const v = this.view; const M = this.M;
    const got = v.neighbors.got[s] || [];
    const have = new Set(got.filter((g) => !g.bonus).map((g) => g.country));
    const own = ownRoutes(M, { claims }, s);
    for (const c of neighborCountries(M, own, v.cfg)) have.add(c);   // соединения засчитываются сразу и навсегда
    const touched = new Set();
    for (const r of own) if (!r.ring) for (const c of [r.from, r.to]) if (M.country[c]) touched.add(M.country[c]);
    const k = have.size;
    return { have, touched, k, pts: neighborPoints(v.cfg, k), next: neighborPoints(v.cfg, k + 1) - neighborPoints(v.cfg, k), bonus: got.filter((g) => g.bonus).reduce((a, g) => a + g.points, 0) };
  }
  neighborsBlock() {
    const v = this.view; const M = this.M;
    if (!v.cfg.modules.neighbors) return null;
    const me = v.players[v.me] ? v.me : null;
    const ALL = [...new Set(Object.values(M.country))];
    const pointsOf = (country) => Object.keys(M.country).filter((c) => M.country[c] === country);
    const opp = v.players.map((p, s) => ({ p, s })).filter(({ s }) => s !== me).map(({ p, s }) => { const x = this.neighborsInfo(s); return `${p.name} ${x.k} (${x.pts})`; }).join(' · ');
    if (me == null) return h('div.nbbox', h('h4', 'Соседи'), h('div.small', opp));
    const x = this.neighborsInfo(me);
    const boxHl = () => this.hoverHl(ALL.filter((c) => x.have.has(c)).flatMap(pointsOf));
    const chips = ALL.map((c) => {
      const st = x.have.has(c) ? 'ok' : x.touched.has(c) ? 'half' : 'no';
      const tip = st === 'ok' ? 'соединена' : st === 'half' ? 'ваша сеть доходит до границы, но ещё не соединена с другой страной' : 'сеть ещё не доходит';
      return h('span.nb.' + st, { title: `${c}: ${tr(tip)}`, onmouseenter: () => this.hoverHl(pointsOf(c)), onmouseleave: () => boxHl() }, st === 'ok' ? '✓ ' : st === 'half' ? '◐ ' : '', c);
    });
    const ruleTip = 'Страна соединена, если из её пункта можно проехать по вашим перегонам в пункт другой страны и на пути не меньше 2 перегонов внутри Беларуси. Окружная, чужие перегоны и станции не считаются. Очки начисляются сразу и не сгорают: 2 страны — 12, 3 — 20, 4 — 30, 5 — 42.';
    // свёрнуто по умолчанию (в заголовке — счёт), чтобы журнал не сжимался; состояние помним между ходами
    return h('details.nbbox', { title: ruleTip, open: !!this.nbOpen, ontoggle: (e) => { this.nbOpen = e.target.open; }, onmouseenter: boxHl, onmouseleave: () => this.hoverEnd() },
      h('summary', 'Соседи ', h('span.small', `· ${x.k} из 5 — ${x.pts} очк.`), ' ', ruleLink('m-neighbors', 'Соседи в правилах')),
      h('div.nbchips', chips),
      h('div.small', h('b', `Соединено ${x.k} из 5 — ${x.pts} очк.`), x.bonus ? ` (+${x.bonus} бонус)` : '',
        x.k < 2 ? ' ' + tr(`Первые очки — за 2 страны: ${neighborPoints(v.cfg, 2)}`) : x.k < 5 ? ` ${tr(`Следующая страна: +${x.next}`)} (${tr(`всего ${x.pts + x.next}`)})` : ''),
      x.k < 2 && x.touched.size >= 2 && x.have.size === 0 ? h('div.small.muted', 'Сеть касается двух стран, но они ещё не соединены путём через Беларусь (нужно ≥ 2 внутренних перегона подряд).') : null,
      opp ? h('div.small.muted', `Соперники: ${opp}`) : null);
  }
  /** Погранпереход: какой у вас запас на доплату и как часто она бывает. */
  tunnelHintHtml(rid) {
    const v = this.view; const M = this.M; const r = M.routes[rid];
    if (!r?.tunnel || r.ghost || !v.players[v.me] || v.claims[rid] != null || v.phase !== 'play') return '';
    const hand = v.hand || {};
    const colors = Object.keys(hand).filter((c) => c !== 'loco');
    // цвет оплаты: цвет перегона или (для серого) цвет, которого больше всего
    const c = r.color !== 'grey' ? r.color : colors.sort((a, b) => (hand[b] || 0) - (hand[a] || 0))[0];
    const have = (hand[c] || 0) + (hand.loco || 0);
    if (have < r.length) return `<br>🛂 ${tr('Погранпереход: сначала нужно собрать')} ${r.length} ${tr('карт(ы) для оплаты.')}`;
    const spare = have - r.length;
    const k = v.cfg.leader4 && isSoleLeader(v, v.me) ? 4 : 3;
    // вероятность, что открытая карта совпадёт: своего цвета 12 и Локомотивов 14 на 110 карт колоды
    const p = 26 / 110;
    const binom = (n, x) => { let r2 = 1; for (let i = 1; i <= x; i++) r2 = (r2 * (n - i + 1)) / i; return r2; };
    const atLeast = (m) => { let s = 0; for (let x = m; x <= k; x++) s += binom(k, x) * p ** x * (1 - p) ** (k - x); return s; };
    const pct = (x) => `${Math.round(x * 100)}%`;
    const dip = (v.routeCards?.[v.me] || []).includes('e5');
    const risk = dip ? tr('у вас есть «Дипломатический коридор» — доплаты не будет') : spare >= 2 ? tr('запаса хватит почти всегда') : spare === 1 ? tr(`запаса хватит в ${pct(1 - atLeast(2))} случаев`) : tr(`доплатить нечем: в ${pct(atLeast(1))} случаев ход пропадёт`);
    return `<br>🛂 ${tr(`Погранконтроль: откроют ${k} карт(ы); доплата нужна в ${pct(atLeast(1))} случаев, 2 и больше — в ${pct(atLeast(2))}.`)} ${tr(`Ваш запас после оплаты: ${spare}`)} — <b>${risk}</b>`;
  }
  /** Как изменятся цели, если занять перегон rid: строки для подсказки на поле. */
  goalDeltaHtml(rid) {
    const v = this.view; const M = this.M;
    if (!v || !v.players[v.me] || v.phase !== 'play' || v.claims[rid] != null) return '';
    const v2 = { ...v, claims: { ...v.claims, [rid]: v.me } };
    const lines = [];
    for (const gid of v.goals.open) {
      if (v.goals.race[gid] != null) continue;
      let a, b;
      try { a = goalMetric(M, v, v.me, gid); b = goalMetric(M, v2, v.me, gid); } catch { continue; }
      if (a === b) continue;
      const need = (v.cfg.duelOn || v.cfg.goalRace) ? RACE_THRESHOLDS[gid] : null;
      lines.push(`🏆 ${tr(M.goals[gid].name)}: ${a} → <b>${b}</b>${need ? ' ' + tr(`из ${need}`) : ''}${need && b >= need ? ' ✓' : ''}`);
    }
    if (v.cfg.modules.neighbors) {
      const a = this.neighborsInfo(v.me), b = this.neighborsInfo(v.me, v2.claims);
      if (b.k > a.k) lines.push(`🌍 ${tr('Соседи')}: ${a.k} → <b>${b.k}</b> ${tr('стран')}, +${b.pts - a.pts} ${tr('очк.')} (${[...b.have].filter((c) => !a.have.has(c)).join(', ')})`);
    }
    return lines.length ? '<br>' + lines.join('<br>') : '';
  }
  /** Подсказка: что сделал бы бот «Эксперт» на вашем месте. */
  hint() {
    const v = this.view; const M = this.M;
    const legal = this.legal;
    if (!legal.length || v.pending || v.phase !== 'play') return toast('Подсказка доступна в свой ход');
    let a = null;
    try { a = smartMove('expert')(this.app.E, v, legal, makeRng(Date.now() & 0xffff)); } catch (e) { console.warn(e); }
    if (!a) return toast('Не получилось подобрать ход');
    const col = (c) => (c === 'loco' ? 'Локомотив' : COLOR_NAMES[c]);
    let text = '';
    if (a.type === 'claim') {
      const r = M.routes[a.route];
      text = `Займите перегон ${M.cities[r.from].name} — ${M.cities[r.to].name} (${r.length} ваг.)`;
      this.board.focus([r.from, r.to]);
      this.board.flashRoute(r.id, '#FFC400', '💡', 6, 'label');
    } else if (a.type === 'draw' && a.source === 'up') {
      text = `Возьмите открытую карту: ${col(v.faceUp[a.index])}`;
      const el = this.right.querySelector('.market')?.children[a.index];
      el?.classList.add('hinted'); setTimeout(() => el?.classList.remove('hinted'), 4000);
    } else if (a.type === 'draw') text = 'Возьмите карту из колоды вслепую';
    else if (a.type === 'tickets' || a.type === 'ticketRow') text = 'Возьмите новые маршруты: вагонов и времени хватает';
    else if (a.type === 'station') { text = `Поставьте станцию в городе ${M.cities[a.city].name} — она спасёт маршрут`; this.board.focus([a.city]); }
    else if (a.type === 'swap') text = 'Смените состав: в руке нет нужных цветов';
    else text = 'Можно пропустить ход';
    toast('💡 ' + text, 'info', 6000);
  }
  doneTickets() {
    const v = this.view; const M = this.M;
    const comp = components(this.myNet || []);
    return new Set((v.tickets[v.me] || []).filter((id) => comp.same(M.tickets[id].from, M.tickets[id].to)));
  }
  /** Маршруты, выполненные только благодаря станциям. */
  stationHelped() {
    const v = this.view; const M = this.M;
    const own = components(Object.keys(v.claims).filter((r) => v.claims[r] === v.me).map((r) => M.routes[r]));
    const done = this.doneTickets();
    return new Set([...done].filter((id) => !own.same(M.tickets[id].from, M.tickets[id].to)));
  }
  touches(city) { const v = this.view; return components(this.myNet || []).has(city) || (v.stationsAt[city] || []).includes(v.me); }

  // ---------- действия ----------
  async act(a) {
    const res = await this.ctrl.submit(a);
    if (!res.ok) toast(res.error, res.queued ? 'info' : 'err');
    return res;
  }
  draw(a) {
    if (this.view.cfg.modules.depots && a.source === 'deck') a.wh = this.whTarget ?? this.view.me;
    return this.act({ type: 'draw', ...a });
  }
  clickRoute(rid) {
    const v = this.view;
    if (this.mode) return;
    if (!this.isMine || v.phase !== 'play' || v.pending || v.ts.drawn) {
      if (v.turn !== v.me || v.phase !== 'play') toast('Сейчас не ваш ход');
      else if (v.ts.drawn) toast('Сначала возьмите вторую карту');
      return;
    }
    this.claimDlg?.close(); // одно окно оплаты за раз: щелчок по другому перегону заменяет окно
    this.select(rid);
    claimDialog(this, rid);
  }
  select(rid) { this.selRoute = rid; this.render(); }
  clickCity(cid) {
    const v = this.view;
    // двойной клик (или двойное касание) по городу — окно «О городе»
    const now = Date.now();
    if (!this.mode && this.lastCity?.id === cid && now - this.lastCity.t < 450) { this.lastCity = null; return cityDialog(this, cid); }
    this.lastCity = { id: cid, t: now };
    if (this.mode === 'station') {
      const st = this.legal.find((a) => a.type === 'station');
      if (!st || !st.cities.includes(cid)) return toast('Здесь станцию поставить нельзя');
      this.setMode(null); stationDialog(this, cid, st.cost);
    } else if (this.mode === 'depot' || this.mode === 'setupDepot') {
      if (v.depots[cid] != null) return toast('В этом городе уже есть депо');
      const type = this.mode === 'depot' ? 'placeDepot' : 'setupDepot';
      this.setMode(null); this.act({ type, city: cid });
    } else {
      this.highlight(this.hl.includes(cid) ? [] : [cid], true);
    }
  }
  pickableCities() {
    const v = this.view;
    if (this.mode === 'station') return new Set(this.legal.find((a) => a.type === 'station')?.cities || []);
    return new Set(this.M.cityList.filter((c) => v.depots[c.id] == null).map((c) => c.id));
  }
  setMode(m) {
    this.mode = m;
    const text = { station: 'Щёлкните город для станции', depot: 'Щёлкните город без депо', setupDepot: 'Поставьте пятое депо: щёлкните город без депо' }[m];
    this.banner.replaceChildren(tr(text || ''), m && m !== 'setupDepot' ? h('button', { onclick: () => this.setMode(null) }, 'Отмена') : '');
    this.banner.classList.toggle('hidden', !m);
    this.render();
  }
  // ---- подсветка по наведению: снимается, когда мышь ушла ИЛИ элемент-источник исчез при перерисовке
  // (иначе mouseleave не приходит, и линия мигает несколько ходов подряд)
  hoverMark(stop) { this.hoverEnd(); const el = [...document.querySelectorAll(':hover')].pop() || null; this.hov = { el, stop }; }
  hoverEnd() { const x = this.hov; this.hov = null; x?.stop(); }
  hoverCheck() { if (this.hov && !(this.hov.el && this.hov.el.isConnected)) this.hoverEnd(); }
  hoverHl(cities) { this.hoverMark(() => this.highlight([])); this.highlight(cities, true); }
  highlight(cities, pin) { this.hl = cities; if (pin !== undefined) this.hlPinned = pin; this.board.update(this.view, { sel: this.selRoute, hl: this.hl, can: this.canSet(), pickCities: this.mode ? this.pickableCities() : null, stationRoutes: this.stationRoutes }); }
  canSet() { const s = new Set(); const v = this.view; if (this.isMine && v.ts.drawn === 0 && v.phase === 'play' && !v.pending) for (const a of this.legal) if (a.type === 'claim') s.add(a.route); return s; }

  autoDialogs() {
    const v = this.view;
    // решение уже принято за игрока (бот по таймеру, замена ботом) — закрыть устаревшее окно
    if (this.autoDlg && !this.legal.some((x) => x.type === this.autoDlg.kind)) { this.autoDlg.dlg?.close(); this.autoDlg = null; }
    // окно оплаты перегона больше не актуально: ход сделан (в т.ч. ботом за игрока), перегон занят или ход перешёл
    if (this.claimDlg && !this.legal.some((x) => x.type === 'claim' && x.route === this.claimDlg.route)) this.claimDlg.close();
    // «осиротевшие» окна оплаты (на случай двойного открытия) — убрать
    for (const m of document.querySelectorAll('.modal.claim')) if (!this.claimDlg || m !== this.claimDlg.el) m.closest('.modal-back')?.remove();
    if (document.querySelector('.modal-back')) return;
    const key = (k) => `${k}:${v.seq}`;
    const a = this.legal[0];
    if (!a) return;
    if (a.type === 'setupTickets' && this.dlgKey !== key('st')) {
      this.dlgKey = key('st');
      this.autoDlg = { kind: a.type }; this.autoDlg.dlg = ticketsDialog(this, { title: 'Стартовые маршруты', offer: a.offer, min: a.min, maxLong: a.maxLong, onDone: (t) => this.act({ type: 'setupTickets', tickets: t }) });
    } else if (a.type === 'setupPostcards' && this.dlgKey !== key('sp')) {
      this.dlgKey = key('sp');
      this.autoDlg = { kind: a.type }; this.autoDlg.dlg = ticketsDialog(this, { title: 'Туристические открытки', offer: [], min: 0, postOffer: a.offer, postMin: a.min, onDone: (_, p) => this.act({ type: 'setupPostcards', postcards: p }) });
    } else if (a.type === 'setupDepot' && this.mode !== 'setupDepot') {
      this.setMode('setupDepot');
    } else if (a.type === 'keep' && this.dlgKey !== key('k')) {
      this.dlgKey = key('k');
      this.autoDlg = { kind: a.type }; this.autoDlg.dlg = ticketsDialog(this, { title: a.offer.length ? 'Новые маршруты' : 'Туристические открытки', offer: a.offer, min: a.min, postOffer: a.postOffer, postMax: a.postMax ?? 1, onDone: (t, p) => this.act({ type: 'keep', tickets: t, postcards: p }) });
    } else if (a.type === 'tunnelPay' && this.dlgKey !== key('t')) {
      this.dlgKey = key('t'); this.autoDlg = { kind: a.type, dlg: tunnelDialog(this) };
    } else if (a.type === 'discard' && this.dlgKey !== key('d')) {
      this.dlgKey = key('d'); this.autoDlg = { kind: a.type, dlg: discardDialog(this) };
    }
  }

  tick() {
    const v = this.view;
    if (!v || v.phase === 'over') { this.timerEl.textContent = ''; return; }
    const lim = (v.cfg.turnTimer || 0) * 60;
    const el = Math.floor((Date.now() - this.waitSince) / 1000);
    if (!lim) { this.timerEl.textContent = ''; return; }
    const left = lim - el;
    this.timerEl.textContent = left > 0 ? `⏱ ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : tr('⏱ время вышло');
    if (left <= 0 && this.ctrl.mode === 'host' && !this.forceShown) {
      const seat = v.pending ? v.pending.seat : v.phase === 'play' ? v.turn : null;
      const info = this.ctrl.seatsInfo()[seat];
      if (seat != null && seat !== v.me && info?.kind === 'human') {
        this.forceShown = true;
        modal({ title: 'Время хода вышло', body: h('p', `Сделать ход за игрока «${info.name}» ботом «Средний»?`), buttons: [{ text: 'Ждать', onClick: (c) => { c(); this.waitSince = Date.now(); this.forceShown = false; } }, { text: 'Сходить ботом', primary: true, onClick: (c) => { c(); this.forceShown = false; this.waitSince = Date.now(); this.ctrl.forceBotMove(seat); } }], onClose: () => { this.forceShown = false; } });
      }
    }
  }

  replaceDialog(seat) {
    const name = this.ctrl.seatsInfo()[seat]?.name;
    let level = 'medium';
    modal({
      title: 'Заменить ботом', body: [h('p', `Игрок «${name}» не в сети. Бот продолжит с его картами и маршрутами. Если игрок вернётся, место можно отдать ему обратно.`),
        h('select', { onchange: (e) => { level = e.target.value; } }, Object.entries(BOTS).map(([k, b]) => h('option', { value: k, selected: k === 'medium' }, b.name)))],
      buttons: [{ text: 'Отмена', onClick: (c) => c() }, { text: 'Заменить', primary: true, onClick: (c) => { c(); this.ctrl.replaceWithBot(seat, level); } }],
    });
  }

  menu() {
    const items = [
      h('button', { onclick: () => { m.close(); this.board.fit(); } }, 'Отдалить до краёв поля'),
      this.view?.phase === 'over' ? h('button', { onclick: () => { m.close(); showResults(this); } }, 'Итоги партии') : null,
      h('button', { onclick: () => { m.close(); this.exit(); } }, 'Выйти на главную'),
      h('button.danger', { onclick: () => { m.close(); this.deleteGame(); } }, this.ctrl.mode === 'guest' ? 'Убрать партию из моего списка' : 'Удалить партию'),
    ];
    const m = modal({ title: 'Меню', body: h('div.col', items, this.ctrl.mode !== 'local' ? h('p.small.muted', 'Партия сохраняется на сервере: вернуться можно с главной страницы или по коду возврата.') : h('p.small.muted', 'Партия с ботами сохраняется в этом браузере.')) });
  }
  async deleteGame() {
    const c = this.ctrl;
    if (c.mode === 'local') {
      if (!await confirmBox('Удалить партию', 'Удалить эту партию с ботами? Продолжить её будет нельзя.', 'Удалить')) return;
      this.close(); clearOffline(); this.app.go('#/');
    } else if (c.mode === 'host') {
      if (!await confirmBox('Удалить партию', 'Удалить партию на сервере для всех игроков? Её нельзя будет продолжить; гости увидят сообщение об удалении.', 'Удалить')) return;
      try { await c.deleteRoom(); } catch (e) { toast('Не удалось удалить: ' + e.message, 'err', 7000); return; }
      dropSession(c.backendKind, c.room.id); this.exit(); toast('Партия удалена', 'ok');
    } else {
      if (!await confirmBox('Убрать из списка', 'Убрать партию из списка на этом устройстве? Удалить её для всех может только хозяин. Вернуться можно по коду комнаты и коду возврата.', 'Убрать')) return;
      dropSession(c.backendKind, c.room.id); this.exit();
    }
  }
  exit() { this.close(); this.app.go('#/'); }
  close() { clearInterval(this.timer); this.off?.(); this.ctrl.close(); }
}

/** Итог партии для списка «Вернуться в партию» и рейтинга: имена, очки, победитель. */
export function resultSummary(v) {
  const r = v.result;
  return { winner: r.rows[r.order[0]].name, rows: r.order.map((i) => ({ name: r.rows[i].name, total: r.rows[i].total })) };
}
