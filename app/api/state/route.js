import { NextResponse } from "next/server";
import { mergeState, nowISO } from "../../../lib/merge";
import { readState, writeState, persistent, readKey } from "../../../lib/store";
import { LOANS_KEY } from "../../../lib/loans";
import { whoIs } from "../../../lib/auth";
import { sameName } from "../../../lib/users";
import { cleanHours, hoursToAlloc } from "../../../lib/hours";
import { cleanOvertime, MAX_OVERTIME } from "../../../lib/overtime";
import { asAlloc } from "../../../lib/alloc";

export const dynamic = "force-dynamic";

const EMPTY = { employees: [], projects: [], partners: [], reasons: [], transfers: [], admins: [], log: [], deleted: {}, pms: {}, codes: {}, projectMeta: {}, teams: [], entries: [], fin: [], fpv: [], settings: { approvalMode: "give" }, kv: {} };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const byId = (list) => new Map((list || []).map((x) => [x.id, x]));
const newer = (a, b) => (a && a.updatedAt || "") > (b && b.updatedAt || "");

/* Повний застосунок відкривають дві ролі:
   admin — бачить і править усе;
   hrd   — бачить людей, проєкти й переведення, створює та править СВОЇ
           переведення і веде табель лише своїх команд.
   Відповідальні (owner) працюють через /api/team.
   Роль береться з облікового запису на сервері, а не з тіла запиту. */
async function desk(request) {
  const me = await whoIs(request);
  if (me.error) return { res: NextResponse.json({ error: me.error }, { status: 401 }) };
  if (me.role !== "admin" && me.role !== "hrd" && me.role !== "accountant") {
    return { res: NextResponse.json({ error: "Цей розділ доступний адміністратору, HRD і бухгалтеру." }, { status: 403 }) };
  }
  return { me };
}

const ownTeams = (state, me) => new Set((state.teams || []).filter((t) => sameName(t.owner, me.name)).map((t) => t.id));

async function viewFor(state, me) {
  // _now — час сервера: клієнт вирівнює за ним свої позначки часу правок.
  const full = { ...EMPTY, ...state, _persistent: persistent, _view: me.role, _now: nowISO() };
  // _loans — години позичання між проєктами (окремий ключ, веде PM через /api/pm). Лише для розрахунку тегів.
  if (me.role === "admin") return { ...full, _loans: (await readKey(LOANS_KEY)) || [] };
  // Бухгалтер бачить дані, потрібні для розрахунку тегів і відомостей, але не журнал дій інших.
  if (me.role === "accountant") return { ...full, _loans: (await readKey(LOANS_KEY)) || [], log: (state.log || []).filter((l) => sameName(l.who, me.name)) };
  const own = ownTeams(state, me);
  const ownPeople = new Set((state.employees || []).filter((e) => own.has(e.teamId) || (e.teamHist || []).some((h) => own.has(h.teamId))).map((e) => e.id));
  return {
    ...full,
    teams: (state.teams || []).filter((t) => own.has(t.id)),
    entries: (state.entries || []).filter((x) => ownPeople.has(x.employeeId)),
    log: (state.log || []).filter((l) => sameName(l.who, me.name)),
    fin: [], // місяць для фін. обліку — лише адміністратор
    fpv: [], // довідник FPV і відомості ЗП — лише адміністратор
  };
}

/* Перевірка правок HRD. Застарілі копії чужих записів (з давнішою позначкою
   часу) не вважаються правкою — злиття однаково лишить серверну версію.
   Повертає текст помилки або null. Позначки часу правок лишаються клієнтськими
   (клієнт вирівнює їх за _now сервера): якби сервер ставив свій час, відповідь
   на старіший запит «перемагала» б цифри, введені, поки запит ішов. */
function guardHrd(stored, inc, me) {
  const stamp = nowISO();
  const mine = (t) => sameName(t.partner, me.name);
  const tomb = stored.deleted || {};
  // Видаляти й відновлювати записи може лише адміністратор.
  inc.deleted = tomb;

  // Переведення: нові — лише від свого імені, правити — лише свої.
  const tBefore = byId(stored.transfers);
  for (const t of inc.transfers || []) {
    const old = tBefore.get(t.id);
    if (!old && tomb["t:" + t.id]) continue;
    if (!old) {
      if (!mine(t)) return "нове переведення має бути підписане вашим ім'ям";
      t.partner = me.name;
      t.approvals = (t.approvals || []).map((a) => ({ ...a, status: "pending", by: "", at: "", comment: "" }));
      t.createdAt = t.createdAt || stamp;
      continue;
    }
    if (same(old, t) || !newer(t, old)) continue;
    if (!mine(old) || !mine(t)) return "правити можна лише свої переведення";
    // Погодження ставить PM: якщо розподіл не змінився, лишаємо їх як на сервері.
    if (same(old.to, t.to)) t.approvals = old.approvals || [];
  }

  // Довідник людей і проєктів HRD не змінює.
  const eBefore = byId(stored.employees);
  for (const e of inc.employees || []) {
    const old = eBefore.get(e.id);
    if (!old && tomb["e:" + e.id]) continue;
    if (!old) return "додавати людей до довідника може лише адміністратор";
    if (!same(old, e) && newer(e, old)) return "змінювати довідник людей може лише адміністратор";
  }
  const known = new Set(stored.projects || []);
  if ((inc.projects || []).some((p) => !known.has(p) && !tomb["p:" + p])) return "додавати проєкти може лише адміністратор";
  const knownPP = new Set(stored.partners || []);
  if ((inc.partners || []).some((p) => !knownPP.has(p) && !tomb["pp:" + p])) return "змінювати список People Partners може лише адміністратор";

  // Налаштування, PM і коди — лише адміністратор: беремо серверні значення.
  inc.pms = stored.pms || {};
  inc.codes = stored.codes || {};
  inc.projectMeta = stored.projectMeta || {};
  inc.settings = stored.settings || {};
  inc.kv = stored.kv || {};
  inc.admins = stored.admins || [];
  inc.fin = stored.fin || [];
  inc.fpv = stored.fpv || [];
  // Поля відомостей ЗП у картках людей править лише адміністратор.
  const PAY = ["payType", "payLegal", "payFixed", "payLike", "payOff", "fileType", "fileFixed", "payFio", "fileFio"];
  const eStored = byId(stored.employees);
  (inc.employees || []).forEach((e) => { const o = eStored.get(e.id); if (o) PAY.forEach((k) => { if (k in o) e[k] = o[k]; else delete e[k]; }); });
  inc.log = (inc.log || []).filter((l) => sameName(l.who, me.name));

  // Команди: лише свої, і лише подання періоду.
  const own = ownTeams(stored, me);
  const tmBefore = byId(stored.teams);
  for (const t of inc.teams || []) {
    const old = tmBefore.get(t.id);
    if (!old && tomb["tm:" + t.id]) continue;
    if (!old) return "створювати команди може лише адміністратор";
    if (same(old, t) || !newer(t, old)) continue;
    if (!own.has(t.id)) return "табель команди «" + old.name + "» веде " + (old.owner || "адміністратор");
    const { submitted: s1, updatedAt: u1, updatedBy: b1, ...restOld } = old;
    const { submitted: s2, updatedAt: u2, updatedBy: b2, ...restNew } = t;
    if (!same(restOld, restNew)) return "змінювати команду може лише адміністратор";
    const before = s1 || {}, after = s2 || {};
    for (const k of Object.keys(before)) {
      if (!same(before[k], after[k])) return "відкрити поданий період може лише адміністратор";
    }
    for (const k of Object.keys(after)) if (!before[k]) after[k] = { by: me.name, at: stamp };
    t.updatedBy = me.name;
  }

  // Табель: лише люди своїх команд і лише неподані періоди.
  const empTeam = new Map((stored.employees || []).map((e) => [e.id, [e.teamId, ...(e.teamHist || []).map((h) => h.teamId)].filter(Boolean)]));
  const enBefore = byId(stored.entries);
  for (const x of inc.entries || []) {
    const old = enBefore.get(x.id);
    if (old && (same(old, x) || !newer(x, old))) continue;
    const team = (empTeam.get(x.employeeId) || []).map((id) => tmBefore.get(id)).find((t) => t && own.has(t.id));
    if (!team) return "вносити відсотки можна лише для людей своєї команди";
    if (Array.isArray(x.hours) && x.hours.length) {
      const hours = cleanHours(x.hours);
      if (!hours) return "забагато годин: у періоді їх не може бути більше 744";
      x.hours = hours;
      x.alloc = hoursToAlloc(hours);
    }
    if (Object.prototype.hasOwnProperty.call(x, "overtime")) {
      const ot = cleanOvertime(x.overtime);
      if (ot === null) return "овертайм за період не може бути більше " + MAX_OVERTIME + " год";
      if (ot.length) x.overtime = ot; else delete x.overtime;
    }
    if ((team.submitted || {})[x.periodKey]) return "період уже подано — відкрити його може адміністратор";
    x.updatedBy = me.name;
  }
  return null;
}

/* Правки бухгалтера. Бухгалтер веде:
   — довідник співробітників: ім'я, посада, ід, локація, команда, стартовий проєкт, додавання нових
     (прибирати людей і заміняти весь довідник може лише адміністратор);
   — поля відомостей ЗП у картках людей (юрособа, Штат/Гіг, фіксований розподіл, «тег як у», виключення);
   — довідник FPV і налаштування відомостей.
   Решта (переведення, проєкти, команди, табель, налаштування) береться з сервера. Повертає текст помилки або null. */
const ACC_EMP_KEYS = ["name", "position", "extId", "location", "teamId", "teamAlloc", "teamHist", "base"];
const ACC_PAY_KEYS = ["payLegal", "payType", "payFixed", "payLike", "payOff", "fileFixed", "fileType", "payFio", "fileFio"];
const baseProjects = (b) => asAlloc(b).map((x) => x.project).filter(Boolean);

function guardAccountant(stored, inc, me) {
  const tomb = stored.deleted || {};
  // Відомі проєкти — як allProjects у браузері: довідник + ті, що вже трапляються в людях і переведеннях.
  const projects = new Set([...(stored.projects || [])]);
  (stored.employees || []).forEach((e) => baseProjects(e.base).forEach((p) => projects.add(p)));
  (stored.transfers || []).forEach((t) => [...asAlloc(t.from), ...asAlloc(t.to)].forEach((x) => x.project && projects.add(x.project)));
  const teamIds = new Set((stored.teams || []).map((t) => t.id));
  const incE = byId(inc.employees);
  const eStored = byId(stored.employees);

  const checkEmp = (e, old) => {
    e.name = String(e.name || "").trim();
    if (!e.name) return "у співробітника має бути ім'я";
    const was = new Set(old ? [...baseProjects(old.base), ...baseProjects(old.teamAlloc)] : []);
    const unknown = [...baseProjects(e.base), ...baseProjects(e.teamAlloc)].filter((p) => !projects.has(p) && !was.has(p));
    if (unknown.length) return "проєкту «" + unknown[0] + "» немає в довіднику — нові проєкти додає адміністратор";
    if (e.teamId && e.teamId !== (old && old.teamId) && !teamIds.has(e.teamId)) return "такої команди немає";
    return null;
  };

  const employees = [], touched = new Set();
  for (const o of stored.employees || []) {
    const n = incE.get(o.id);
    // Людину, яку бухгалтер не надіслав, сервер лишає: прибирати може лише адміністратор.
    if (!n || !newer(n, o)) { employees.push(o); continue; }
    const out = { ...o, updatedAt: n.updatedAt };
    ACC_EMP_KEYS.forEach((k) => { if (k in n) out[k] = n[k]; });
    ACC_PAY_KEYS.forEach((k) => { if (n[k]) out[k] = n[k]; else delete out[k]; });
    const why = checkEmp(out, o);
    if (why) return why;
    employees.push(out); touched.add(out.id);
  }
  for (const n of inc.employees || []) {
    if (eStored.has(n.id) || tomb["e:" + n.id]) continue;
    const e = { id: n.id, updatedAt: n.updatedAt || nowISO() };
    ACC_EMP_KEYS.concat(ACC_PAY_KEYS).forEach((k) => { if (k in n) e[k] = n[k]; });
    if (!e.base) e.base = ""; // без проєкту — «не розподілено»
    const why = checkEmp(e);
    if (why) return why;
    employees.push(e); touched.add(e.id);
  }
  // Дублікати імен перевіряємо лише для змінених і нових людей (старі дані не блокують збереження).
  const names = new Map();
  employees.filter((e) => !touched.has(e.id)).forEach((e) => names.set(String(e.name || "").trim().toLowerCase(), e.id));
  for (const e of employees.filter((x) => touched.has(x.id))) {
    const k = String(e.name || "").trim().toLowerCase();
    if (names.has(k) && names.get(k) !== e.id) return "співробітник «" + e.name + "» уже є в довіднику";
    names.set(k, e.id);
  }

  // Після перейменування в переведеннях оновлюється лише ім'я людини.
  const nameOf = new Map(employees.filter((e) => touched.has(e.id)).map((e) => [e.id, e.name]));
  const transfers = (stored.transfers || []).map((t) => {
    const nm = nameOf.get(t.employeeId);
    return nm && t.employeeName !== undefined && t.employeeName !== nm ? { ...t, employeeName: nm, updatedAt: nowISO() } : t;
  });

  const keep = { ...stored, employees, transfers };
  keep.fpv = inc.fpv || stored.fpv || []; // довідник FPV бухгалтер веде повністю (злиття нижче лишить новіші правки)
  keep.settings = { ...(stored.settings || {}), pay: (inc.settings && inc.settings.pay) || (stored.settings || {}).pay };
  // Правку налаштувань відомостей бухгалтером позначаємо часом, щоб її не затерла старіша копія адміністратора.
  if (JSON.stringify(keep.settings.pay) !== JSON.stringify((stored.settings || {}).pay)) keep.kv = { ...(stored.kv || {}), "settings:pay": nowISO() };
  const ownLog = (inc.log || []).filter((l) => sameName(l.who, me.name));
  keep.log = [...ownLog, ...(stored.log || [])];
  Object.keys(inc).forEach((k) => delete inc[k]);
  Object.assign(inc, keep);
  return null;
}

export async function GET(request) {
  const g = await desk(request);
  if (g.res) return g.res;
  const stored = (await readState()) || EMPTY;
  return NextResponse.json(await viewFor(stored, g.me));
}

export async function PUT(request) {
  const g = await desk(request);
  if (g.res) return g.res;

  let incoming;
  try { incoming = await request.json(); }
  catch (e) { return NextResponse.json({ error: "Некоректний запит." }, { status: 400 }); }

  const stored = (await readState()) || EMPTY;
  if (g.me.role === "accountant") {
    const why = guardAccountant(stored, incoming, g.me);
    if (why) return NextResponse.json({ error: why }, { status: 403 });
  }
  if (g.me.role === "hrd") {
    const why = guardHrd(stored, incoming, g.me);
    if (why) return NextResponse.json({ error: why }, { status: 403 });
  }
  const merged = mergeState(incoming, stored);
  merged.updatedAt = nowISO();
  merged.updatedBy = g.me.name;
  await writeState(merged);
  return NextResponse.json(await viewFor(merged, g.me));
}
