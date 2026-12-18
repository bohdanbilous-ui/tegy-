// Овертайм: години понад норму, які вносить відповідальний у Табелі для людей з позначкою «овертайм дозволено»
// (позначку веде адміністратор у картці співробітника). Лежить у записі табеля (`overtime`) і йде бухгалтеру
// у відомості ЗП окремою колонкою та вкладкою. Спільне для браузера й сервера.
import { periodRange } from "./loans";

export const MAX_OVERTIME = 300; // понад це за половину місяця бути не може

// Число годин із кроком 0,25; порожнє, від'ємне й сміття → 0. Понад межу → null (помилка).
export function cleanOvertime(v) {
  if (v == null || v === "") return 0;
  const n = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n > MAX_OVERTIME ? null : n;
}

export const hasOvertime = (entry) => !!(entry && Number(entry.overtime) > 0);

/* Овертайм людини за проміжок [from, to]: сума записів табеля, чий період (половина місяця) повністю лежить у проміжку.
   Парттайм зберігається одним записом у другій половині — він потрапляє в місячний проміжок. */
export function overtimeFor(entries, empId, from, to) {
  let sum = 0;
  (entries || []).forEach((x) => {
    if (x.employeeId !== empId || !(Number(x.overtime) > 0) || !x.periodKey) return;
    const r = periodRange(x.periodKey);
    if (r.from >= from && r.to <= to) sum += Number(x.overtime);
  });
  return Math.round(sum * 100) / 100;
}
