// Овертайм: години понад норму, які вносить відповідальний у Табелі для людей з позначкою «овертайм дозволено»
// (позначку веде адміністратор у картці співробітника). Розбитий по проєктах (юнітах):
// `overtime: [{ project, hours }]` у записі табеля. Йде бухгалтеру у відомості ЗП. Спільне для браузера й сервера.
import { periodRange } from "./loans";
import { cleanHours } from "./hours";

export const MAX_OVERTIME = 300; // понад це за половину місяця бути не може
const r2 = (v) => Math.round(v * 100) / 100;

// Старий формат (одне число без проєкту) читаємо як рядок без проєкту.
export function otList(entry) {
  const o = entry && entry.overtime;
  if (Array.isArray(o)) return o.filter((x) => x && x.project && Number(x.hours) > 0);
  if (Number(o) > 0) return [{ project: "без проєкту", hours: Number(o) }];
  return [];
}
export const otTotal = (list) => r2((list || []).reduce((s, x) => s + (Number(x.hours) || 0), 0));
export const hasOvertime = (entry) => otList(entry).length > 0;
export const otText = (list) => (list || []).map((x) => x.project + " " + x.hours).join("; ");

// Очищення списку: проєкт + години, без дублів і нулів. Понад межу → null (помилка).
export function cleanOvertime(v) {
  if (v == null || v === "") return [];
  const list = Array.isArray(v) ? cleanHours(v) : Number(v) > 0 ? cleanHours([{ project: "без проєкту", hours: Number(v) }]) : [];
  if (!list) return null;
  return otTotal(list) > MAX_OVERTIME ? null : list;
}

/* Овертайм людини за проміжок [from, to]: записи табеля, чий період (половина місяця) повністю лежить у проміжку.
   Парттайм зберігається одним записом у другій половині — він потрапляє в місячний проміжок.
   Повертає { total, by: [{ project, hours }] }. */
export function overtimeFor(entries, empId, from, to) {
  const m = new Map();
  (entries || []).forEach((x) => {
    if (x.employeeId !== empId || !x.periodKey) return;
    const list = otList(x);
    if (!list.length) return;
    const r = periodRange(x.periodKey);
    if (r.from < from || r.to > to) return;
    list.forEach((h) => m.set(h.project, r2((m.get(h.project) || 0) + Number(h.hours))));
  });
  const by = [...m].map(([project, hours]) => ({ project, hours })).sort((a, b) => b.hours - a.hours);
  return { total: otTotal(by), by };
}

// Норма годин проміжку: робочі дні (пн–пт) × 8, свят не враховуємо — так само, як у normHours для періоду.
export function workHours(from, to) {
  let n = 0;
  for (const d = new Date(from + "T00:00:00Z"), end = new Date(to + "T00:00:00Z"); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const w = d.getUTCDay();
    if (w !== 0 && w !== 6) n++;
  }
  return n * 8;
}

/* Тег з урахуванням овертайму. parts — звичайний розподіл людини [{ code, project, pct }] (сума 100) на baseHours годин;
   over — овертайм по проєктах [{ project, hours }]. Години проєктів = pct × норма + овертайм на ньому;
   новий відсоток = години проєкту ÷ (норма + увесь овертайм), цілі числа, сума рівно 100.
   Проєкт без коду лишається окремим рядком без коду, щоб відомість показала проблему. */
export function withOvertime(parts, over, codes, baseHours) {
  const extra = (over || []).filter((x) => Number(x.hours) > 0);
  if (!extra.length || !(parts || []).length || !(baseHours > 0)) return parts;
  const rows = parts.map((p) => ({ code: p.code || "", project: p.project || p.code || "", h: (Number(p.pct) / 100) * baseHours }));
  extra.forEach((x) => {
    const code = (codes || {})[x.project] || "";
    const row = rows.find((r) => (code ? r.code === code : !r.code && r.project === x.project));
    if (row) row.h += Number(x.hours);
    else rows.push({ code, project: x.project, h: Number(x.hours) });
  });
  const total = rows.reduce((s, r) => s + r.h, 0);
  rows.forEach((r) => { const v = (r.h * 100) / total; r.pct = Math.floor(v + 1e-9); r.rest = v - r.pct; });
  let left = 100 - rows.reduce((s, r) => s + r.pct, 0);
  rows.slice().sort((a, b) => b.rest - a.rest).forEach((r) => { if (left > 0) { r.pct++; left--; } });
  return rows.filter((r) => r.pct > 0).map(({ code, project, pct }) => ({ code, project, pct }));
}
