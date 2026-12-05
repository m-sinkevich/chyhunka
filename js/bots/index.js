// Боты работают в браузере хозяина. Интерфейс: chooseAction(E, view, legal, rng) → действие.
import { easyMove } from './easy.js';
import { mediumMove } from './medium.js';
import { mainlineMove } from './mainline.js';
import { smartMove, STYLES } from './smart.js';
export { STYLES };

/** Характер «random» превращается в настоящий по seed партии и месту: один и тот же на всю партию,
 *  у хозяина и после перезагрузки. Игрокам он не показывается до конца партии. */
export function resolveStyle(style, seed, seat) {
  if (style !== 'random') return style || '';
  const keys = Object.keys(STYLES);
  const h = Math.imul((seed >>> 0) ^ 0x9e3779b9, 2654435761) ^ Math.imul(seat + 1, 40503);
  return keys[(h >>> 0) % keys.length];
}

export const BOTS = {
  easy: { name: 'Лёгкий', rank: 1, desc: 'делает ошибки', move: easyMove },
  medium: { name: 'Средний', rank: 2, desc: 'строит кратчайшие пути к маршрутам', move: mediumMove },
  mainline: { name: 'Магистральщик', rank: 2, desc: 'собирает магистрали сквозным экспрессом', move: mainlineMove },
  strong: { name: 'Сильный', rank: 3, desc: 'планирует общую сеть, копит нужные карты, берёт модули и бонусы', move: smartMove('strong') },
  expert: { name: 'Эксперт', rank: 4, desc: 'сравнивает планы, подбирает лучшие маршруты, перекрывает соперников', move: smartMove('expert') },
};

/** Ход бота с защитой: если бот ошибся, берётся простое допустимое действие. */
export function botAction(E, st, seat, level, rng) {
  const legal = E.legal(st, seat);
  if (!legal.length) return null;
  const v = E.view(st, seat);
  const t0 = Date.now();
  let a = null;
  const [lv, style0 = ''] = String(level || '').split('.');   // «expert.tourist» — уровень и характер
  const style = resolveStyle(style0, st.seed, seat);
  try { a = (BOTS[lv] || BOTS.medium).move(E, v, legal, rng, style); } catch (e) { console.warn('бот ошибся', e); }
  const ms = Date.now() - t0;
  if (ms > 300) console.warn(`бот думал ${ms} мс`);
  if (!a || a.template) a = fallback(legal, seat);
  return { ...a, seat };
}

export function fallback(legal, seat) {
  const plain = legal.filter((a) => !a.template);
  const draw = plain.find((a) => a.type === 'draw' && a.source === 'deck' && (a.wh == null || a.wh === seat));
  return draw || plain.find((a) => a.type === 'draw') || plain.find((a) => a.type === 'claim') || plain.find((a) => a.type === 'tickets') || plain[0] || null;
}
