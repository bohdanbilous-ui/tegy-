"use client";
import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import * as XLSX from "xlsx";
import { mergeState, uniq } from "../lib/merge";
import { hoursToAlloc, hoursTotal, hoursText, hasHours, MAX_HOURS } from "../lib/hours";
import { overtimeFor, MAX_OVERTIME } from "../lib/overtime";
import { api } from "../lib/api";
import { workingOn, inTeamOn, lastTeamId, entryKey } from "../lib/people";
import { orderProjects, isInactive } from "../lib/projects";
import { applyLoans, confirmedIndex, normHours, loanText, loanFits } from "../lib/loans";
import { pmList, isPm, pmNormalize, pmText, parsePmLines } from "../lib/pms";
import { donorState, carryApprovals, allocAt } from "../lib/alloc";
import HrMetrics from "./HrMetrics";
import TeamDesk from "./TeamDesk";
import Reminders from "./Reminders";
import PayDesk from "./PayDesk";
import PfChanges from "./PfChanges";
import PmDesk, { LoansAdmin, ReconAdmin } from "./PmDesk";
import TrackerBook, { TrackerAccounts, identityCall } from "./TrackerBook";
import { reconCall } from "./ReconDesk";

/* Вхід через Google: NEXT_PUBLIC_GOOGLE_CLIENT_ID і NEXT_PUBLIC_ALLOWED_DOMAIN.
   Токен перевіряється на сервері (app/api/state/route.js). */
const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || "";

/* Позначки часу правок вирівнюються за годинником сервера: якщо годинник
   комп'ютера відстає, свіжа правка інакше програла б злиттю. */
let clockSkew = 0;
const nowISO = () => new Date(Date.now() + clockSkew).toISOString();
const learnClock = (serverNow, sentAt) => { const t = Date.parse(serverNow || ""); if (t) clockSkew = Math.max(0, t - sentAt + 1); };

/* Ролі: admin — усе; hrd — переведення + табель своїх команд; owner — лише табель. */
const roleOf = (u) => (!u ? "" : u.role || (u.isAdmin ? "admin" : "owner"));
const deskUser = (u) => roleOf(u) === "admin" || roleOf(u) === "hrd" || roleOf(u) === "accountant";
const ROLE_LABEL = { admin: "адміністратор", hrd: "HRD", accountant: "бухгалтер", pm: "PM", owner: "відповідальний" };
const ALLOWED_DOMAIN = process.env.NEXT_PUBLIC_ALLOWED_DOMAIN || "";

/* Довгі пояснення не заважають роботі: згорнуті за замовчуванням, відкриваються кліком. */
function Info({ title = "Як це працює", children }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ margin: "8px 0 0" }}>
      <button className="link" aria-expanded={open} onClick={() => setOpen((o) => !o)} style={{ fontSize: 12.5, color: "#64748B", textDecoration: "none" }}>
        ⓘ {title} {open ? "▴" : "▾"}
      </button>
      {open && <div style={{ margin: "8px 0 0", color: "#64748B", fontSize: 12.5, lineHeight: 1.55, maxWidth: 780 }}>{children}</div>}
    </div>
  );
}

const C = {
  paper: "#F5F7FB", surface: "#FFFFFF", ink: "#0F172A", ink2: "#334155",
  muted: "#64748B", line: "#DDE3EC", lineSoft: "#EEF2F6",
  signal: "#2563EB", signalSoft: "#EFF6FF",
  plan: "#4F46E5", planSoft: "#EEF2FF",
  warn: "#B45309", warnSoft: "#FFF7ED",
  stop: "#B91C1C", stopSoft: "#FEF2F2",
};
const SERIF = '"Inter",ui-sans-serif,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif';
const SANS = '"Inter",ui-sans-serif,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif';
const MONTHS = ["Січень","Лютий","Березень","Квітень","Травень","Червень","Липень","Серпень","Вересень","Жовтень","Листопад","Грудень"];

const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const todayISO = () => iso(new Date());
const fmt = (s) => (s ? s.slice(8, 10) + "." + s.slice(5, 7) + "." + s.slice(0, 4) : "—");
const fmtDT = (s) => { const d = new Date(s); return isNaN(d) ? "—" : fmt(iso(d)) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()); };
const shiftMonth = (n, day) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + n); d.setDate(day); return iso(d); };
const plusDays = (s, n) => { const d = new Date(s + "T00:00:00"); d.setDate(d.getDate() + n); return iso(d); };
const addMonths = (s, n) => { const d = new Date(s + "T00:00:00"); d.setMonth(d.getMonth() + n); return iso(d); };
const daysBetween = (a, b) => Math.round((new Date(b + "T00:00:00") - new Date(a + "T00:00:00")) / 86400000);
const monthKey = (s) => s.slice(0, 7);
const monthLabel = (k) => MONTHS[+k.slice(5, 7) - 1] + " " + k.slice(0, 4);
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const round2 = (n) => String(Number(n.toFixed(2)));
const plural = (n, a, b, c) => { const m = n % 100; if (m > 10 && m < 20) return c; const k = n % 10; return k === 1 ? a : k > 1 && k < 5 ? b : c; };

// Проєкту «Бенч» більше немає: старі записи з ним читаємо як «не розподілено» (порожній розподіл).
const LEGACY_BENCH = "Бенч";
const asAlloc = (v) => (typeof v === "string" ? (v && v !== LEGACY_BENCH ? [{ project: v, percent: 100 }] : [])
  : (v || []).map((x) => ({ project: x.project, percent: Number(x.percent) || 0 })).filter((x) => x.project !== LEGACY_BENCH));
const allocText = (a) => (!a || !a.length ? "—" : asAlloc(a).map((x) => (x.percent === 100 ? x.project : x.project + " " + round2(x.percent) + "%")).join(" + "));
const allocMap = (a) => { const m = {}; asAlloc(a).forEach((x) => (m[x.project] = (m[x.project] || 0) + x.percent)); return m; };
const sameAlloc = (a, b) => {
  const ma = allocMap(a), mb = allocMap(b);
  return [...new Set([...Object.keys(ma), ...Object.keys(mb)])].every((k) => (ma[k] || 0) === (mb[k] || 0));
};

const SEED_PROJECTS = [];
const SEED_PARTNERS = [];
/* Коди продуктів для тегів. Прив'язка «проєкт → код» живе в довіднику проєктів,
   сам тег збирається з поточного розподілу: cbx-47,cbx_pos-13,grp-40. */
const CODES = ["cbx", "nvkl", "dd", "kz", "uz", "pl", "cbx_pos", "cbx_tax", "cbx_acq", "mrktpl", "edi", "grp", "evkc", "fpv"];
const CODE_HINTS = [
  [/checkbox\s*group|^mc\b/i, "grp"], [/group/i, "grp"],
  [/posbox\.?pl|\bpl\b|poland|польщ/i, "pl"],
  [/posbox|\bpos\b/i, "cbx_pos"], [/taxbox|\btax\b|подат/i, "cbx_tax"],
  [/acquir|еквайр|acq/i, "cbx_acq"], [/navkolo|навколо/i, "nvkl"],
  [/dubidoc|дубідок|\bdd\b/i, "dd"], [/edibox|\bedi\b/i, "edi"],
  [/market|mrkt|маркетплейс/i, "mrktpl"], [/казах|\bkz\b/i, "kz"],
  [/узбек|\buz\b/i, "uz"], [/evkc/i, "evkc"], [/fpv/i, "fpv"],
  [/checkbox|чекбокс/i, "cbx"],
];
const guessCode = (name) => (CODE_HINTS.find(([re]) => re.test(name)) || [])[1] || "";

/* Тег: код-відсоток через кому. Відсотки округлюються до цілих так,
   щоб у сумі лишалось рівно 100 — залишки віддаються найбільшим часткам. */
function tagParts(alloc, codes) {
  const rows = [];
  asAlloc(alloc).filter((x) => x.percent > 0).forEach((x) => {
    const code = (codes || {})[x.project] || "";
    const found = rows.find((r) => r.code === code && code);
    if (found) found.raw += x.percent;
    else rows.push({ code, project: x.project, raw: x.percent });
  });
  const sum = rows.reduce((a, r) => a + r.raw, 0) || 1;
  rows.forEach((r) => { const v = (r.raw * 100) / sum; r.pct = Math.floor(v); r.rest = v - r.pct; });
  let left = 100 - rows.reduce((a, r) => a + r.pct, 0);
  rows.slice().sort((a, b) => b.rest - a.rest).forEach((r) => { if (left > 0) { r.pct++; left--; } });
  return rows.filter((r) => r.pct > 0);
}
const tagOf = (alloc, codes) => tagParts(alloc, codes).map((r) => (r.code || "?") + "-" + r.pct).join(",");

/* Звіт годин із таск-менеджера: люди в ньому записані латиницею, тож імена з
   довідника перекладаємо тією ж таблицею і порівнюємо набір слів, а не рядок. */
const TRANSLIT = [["зг", "zgh"], ["ж", "zh"], ["х", "kh"], ["ц", "ts"], ["ч", "ch"], ["ш", "sh"], ["щ", "shch"],
  ["ю", "iu"], ["я", "ia"], ["є", "ie"], ["ї", "i"], ["й", "i"], ["ь", ""], ["'", ""], ["’", ""], ["ґ", "g"],
  ["а", "a"], ["б", "b"], ["в", "v"], ["г", "h"], ["д", "d"], ["е", "e"], ["з", "z"], ["и", "y"], ["і", "i"],
  ["к", "k"], ["л", "l"], ["м", "m"], ["н", "n"], ["о", "o"], ["п", "p"], ["р", "r"], ["с", "s"], ["т", "t"],
  ["у", "u"], ["ф", "f"]];
function translit(s) {
  const t = String(s || "").toLowerCase();
  let out = "";
  for (let i = 0; i < t.length;) {
    const hit = TRANSLIT.find(([k]) => t.startsWith(k, i));
    if (hit) { out += hit[1]; i += hit[0].length; } else { out += t[i]; i++; }
  }
  return out;
}
const nameWords = (s) => translit(s).replace(/[^a-z]+/g, " ").trim().split(" ").filter((w) => w.length > 1).sort();
function editDist(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
/* Транслітерація буває різна: Ihor / Igor, Illia / Ilya, Oleh / Oleg. Зводимо слово
   до спільного вигляду (g→h, y→i, здвоєні літери в одну) і лишаємо запас на одну літеру. */
const canon = (w) => w.replace(/g/g, "h").replace(/y/g, "i").replace(/(.)\1+/g, "$1");
function closeWord(a, b) {
  const x = canon(a), y = canon(b);
  return x === y || (Math.min(x.length, y.length) >= 5 && editDist(x, y) <= 1);
}
function samePerson(a, b) {
  const short = a.length <= b.length ? a : b, long = a.length <= b.length ? b : a;
  return short.length > 1 && short.every((w) => long.some((x) => closeWord(w, x)));
}

/* Відсотки залученості подають двічі на місяць: 01–15 і 16–кінець.
   Кожен період фіксується окремо, тож історія лишається. */
const lastDay = (y, m) => new Date(y, m, 0).getDate();
const periodKey = (y, m, half) => y + "-" + pad(m) + "-H" + half;
const periodOf = (isoDate) => {
  const y = +isoDate.slice(0, 4), m = +isoDate.slice(5, 7), d = +isoDate.slice(8, 10);
  return { y, m, half: d <= 15 ? 1 : 2 };
};
const periodLabel = (p) => MONTHS[p.m - 1] + " " + p.y + ", " + (p.half === 1 ? "01–15" : "16–" + lastDay(p.y, p.m));
const periodStart = (p) => p.y + "-" + pad(p.m) + "-" + (p.half === 1 ? "01" : "16");
const shiftPeriod = (p, n) => {
  let idx = p.y * 24 + (p.m - 1) * 2 + (p.half - 1) + n;
  const y = Math.floor(idx / 24); idx -= y * 24;
  return { y, m: Math.floor(idx / 2) + 1, half: (idx % 2) + 1 };
};

/* Місяць для фін. обліку: дві половини зводяться пропорційно дням
   (01–15 — 15 днів, 16–кінець — решта). Результат округлюється до цілих так,
   щоб сума не змінилась. Якщо одну половину не заповнено, береться інша. */
const monthKeyOf = (y, m) => y + "-" + pad(m);
const finLabel = (fm) => MONTHS[fm.m - 1] + " " + fm.y;
const stepMonth = (fm, n) => { const i = fm.y * 12 + fm.m - 1 + n; return { y: Math.floor(i / 12), m: (i % 12) + 1 }; };
const num2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const allocSig = (a) => asAlloc(a).filter((r) => r.percent > 0).map((r) => r.project + ":" + num2(r.percent)).sort().join("|");
function mergeHalves(a1, a2, days) {
  const x1 = asAlloc(a1).filter((r) => r.percent > 0), x2 = asAlloc(a2).filter((r) => r.percent > 0);
  if (!x1.length && !x2.length) return [];
  const w1 = x1.length && x2.length ? 15 / days : x1.length ? 1 : 0;
  const raw = new Map();
  x1.forEach((r) => raw.set(r.project, (raw.get(r.project) || 0) + r.percent * w1));
  x2.forEach((r) => raw.set(r.project, (raw.get(r.project) || 0) + r.percent * (1 - w1)));
  const rows = [...raw].map(([project, v]) => ({ project, percent: Math.floor(v + 1e-9), rest: v - Math.floor(v + 1e-9) }));
  let left = Math.round([...raw.values()].reduce((s, v) => s + v, 0)) - rows.reduce((s, r) => s + r.percent, 0);
  rows.slice().sort((a, b) => b.rest - a.rest).forEach((r) => { if (left > 0) { r.percent++; left--; } });
  return rows.filter((r) => r.percent > 0).map(({ project, percent }) => ({ project, percent }));
}

const SEED_TEAMS = ["Внутрішня автоматизація", "Маркетинг", "Адмін блок", "People Partner", "Рекрутинг", "Партнершіп"]
  .map((name, i) => ({ id: "tm" + i, name, owner: "", alloc: [], updatedAt: "", updatedBy: "" }));

const SEED_REASONS = [
  "Ротація за запитом команди", "Запит співробітника", "Старт нового проєкту",
  "Завершення проєкту", "Підсилення команди",
  "Часткова зайнятість на другому проєкті",
];
const SEED_EMPLOYEES = [];
const SEED_TRANSFERS = [];

/* Розподіл за переведеннями на відрізок днів: кожен день важить однаково,
   тож переведення з середини періоду дає частку пропорційно дням.
   Дні до найму й після звільнення не рахуються. */
const dayList = (from, to) => {
  const out = [], d = new Date(from + "T00:00:00Z"), end = new Date(to + "T00:00:00Z");
  for (; d <= end; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
};
function roundAlloc(raw) {
  const rows = [...raw].map(([project, v]) => ({ project, percent: Math.floor(v + 1e-9), rest: v - Math.floor(v + 1e-9) }));
  let left = Math.round([...raw.values()].reduce((s, v) => s + v, 0)) - rows.reduce((s, r) => s + r.percent, 0);
  rows.slice().sort((a, b) => b.rest - a.rest).forEach((r) => { if (left > 0) { r.percent++; left--; } });
  return rows.filter((r) => r.percent > 0).map(({ project, percent }) => ({ project, percent }));
}
function blendAlloc(emp, transfers, from, to) {
  const days = dayList(from, to).filter((d) => (!emp.hiredOn || d >= emp.hiredOn) && (!emp.leftOn || d <= emp.leftOn));
  if (!days.length) return [];
  const raw = new Map();
  days.forEach((d) => asAlloc(allocAt(emp, transfers, d)).forEach((r) => raw.set(r.project, (raw.get(r.project) || 0) + (Number(r.percent) || 0) / days.length)));
  return roundAlloc(raw);
}
// Переведення (або повернення з тимчасового), що змінюють розподіл усередині відрізка.
const movesIn = (emp, transfers, from, to) => transfers.filter((t) => t.employeeId === emp.id && !t.cancelled &&
  ((t.effectiveDate > from && t.effectiveDate <= to) || (t.temporary && t.returnDate && t.returnDate > from && t.returnDate <= to)));
const lastDayISO = (y, m) => y + "-" + pad(m) + "-" + pad(lastDay(y, m));
const periodEnd = (p) => p.half === 1 ? p.y + "-" + pad(p.m) + "-15" : lastDayISO(p.y, p.m);

/* ─── погодження ──────────────────────────────────────────────────────────
   Переведення діє з дати незалежно від погодження — PM підтверджують уже
   доконане. Погодження збираються з проєктів, яких торкнулася зміна:
   хто віддає частку людини і хто її приймає. За замовчуванням обов'язкове
   слово того, хто віддає; «обидва» вмикається в налаштуваннях. */
function approvalsFor(from, to, pms) {
  const f = allocMap(from), t = allocMap(to);
  const out = [];
  [...new Set([...Object.keys(f), ...Object.keys(t)])].forEach((project) => {
    const d = (t[project] || 0) - (f[project] || 0);
    if (Math.abs(d) < 0.01) return;
    out.push({
      project, role: d < 0 ? "give" : "take", delta: Math.abs(d),
      pm: (pms || {})[project] || "", status: "pending", by: "", at: "", comment: "",
    });
  });
  return out.sort((a, b) => a.role.localeCompare(b.role));
}
const isRequired = (a, mode) => (mode === "both" ? true : a.role === "give");
function approvalState(t, mode) {
  const list = t.approvals || [];
  if (!list.length) return "none";
  if (list.some((a) => a.status === "rejected")) return "rejected";
  const req = list.filter((a) => isRequired(a, mode));
  if (!req.length) return "approved";
  if (req.every((a) => a.status === "approved")) return "approved";
  return "pending";
}
const APPROVAL = {
  none: { label: "Без погодження", fg: C.muted, bg: "#E6EAF2" },
  pending: { label: "Чекає на PM", fg: C.warn, bg: C.warnSoft },
  approved: { label: "Погоджено", fg: C.signal, bg: C.signalSoft },
  rejected: { label: "Заперечення", fg: C.stop, bg: C.stopSoft },
};

function statusOf(t, today) {
  if (t.cancelled) return "cancelled";
  if (t.effectiveDate > today) return "planned";
  if (t.temporary && t.returnDate && t.returnDate <= today) return "done";
  return "active";
}
const STATUS = {
  planned: { label: "Заплановано", fg: C.plan, bg: C.planSoft },
  active: { label: "Діє", fg: C.signal, bg: C.signalSoft },
  done: { label: "Повернувся", fg: C.muted, bg: "#E6EAF2" },
  cancelled: { label: "Скасовано", fg: C.stop, bg: C.stopSoft },
};

function TextCell({ value, onCommit, placeholder, aria }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input type="text" value={v} placeholder={placeholder} aria-label={aria}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { setV(value); e.currentTarget.blur(); } }}
      onBlur={() => { const t = v.trim(); if (t && t !== value) onCommit(t); else setV(value); }}
      style={{ padding: "7px 9px" }} />
  );
}

/* ─── шаблон і заливка ─────────────────────────────────────────────────── */
const EMP_HEAD = ["Ідентифікатор", "Ім'я", "Прізвище", "Посада", "Проєкт", "%", "Проєкт 2", "%", "Проєкт 3", "%"];
const norm = (v) => String(v ?? "").trim();
const isExample = (s) => /^приклад/i.test(s);

const RE = {
  full: /піб|повне ім|full ?name|ім'?я та прізв|ім'?я і прізв|прізвище,? ?ім/i,
  first: /^ім'?я|first ?name|given/i,
  last: /прізв|last ?name|surname|family/i,
  extId: /ідентифікатор|табельн|employee ?id|^id$|код співроб|№ ?співроб/i,
  position: /посад|position|title|роль|grade/i,
  location: /локац|офіс|місто|компан|юрособ|location|office|city|entity|department|департамент|відділ/i,
  project: /проєкт|проект|project|продукт/i,
  percent: /%|відсот|percent|частк|ставк|fte|завантаж/i,
};

function buildTemplate(projects, partners) {
  const wb = XLSX.utils.book_new();
  const emp = XLSX.utils.aoa_to_sheet([EMP_HEAD,
    ["1001", "Олена", "Кравчук", "Frontend Engineer", projects[0] || "Nordic Bank", 50, projects[1] || "Helix CRM", 50, "", ""]]);
  emp["!cols"] = [{ wch: 16 }, { wch: 18 }, { wch: 20 }, { wch: 28 }, { wch: 24 }, { wch: 7 }, { wch: 24 }, { wch: 7 }, { wch: 24 }, { wch: 7 }];
  XLSX.utils.book_append_sheet(wb, emp, "Співробітники");
  const prj = XLSX.utils.aoa_to_sheet([["Назва проєкту"], ...projects.map((p) => [p])]);
  prj["!cols"] = [{ wch: 30 }];
  XLSX.utils.book_append_sheet(wb, prj, "Проєкти");
  const pps = XLSX.utils.aoa_to_sheet([["Ім'я та прізвище"], ...partners.map((p) => [p])]);
  pps["!cols"] = [{ wch: 30 }];
  XLSX.utils.book_append_sheet(wb, pps, "People Partners");
  XLSX.writeFile(wb, "shablon-spivrobitnykiv.xlsx");
}

/* Розбирає довільну вигрузку за назвами колонок у шапці. Ім'я може бути
   одним стовпчиком або парою «Ім'я» + «Прізвище». Якщо стовпчика з проєктом
   немає — повертає needProject, і людина сама обирає, з якої колонки брати
   проєкт (напр. «Локація») чи куди зарахувати всіх. */
function parseEmployeeRows(rows) {
  const warnings = [];
  if (!rows.length) return { list: [], warnings, head: [], candidates: [], needProject: true };

  let hi = rows.findIndex((r) => r.some((c) => RE.full.test(norm(c)) || RE.first.test(norm(c)) || RE.last.test(norm(c))));
  if (hi === -1) hi = 0;
  const head = rows[hi].map(norm);
  const find = (re) => head.findIndex((h) => re.test(h));

  const fullCol = find(RE.full);
  const firstCol = fullCol === -1 ? find(RE.first) : -1;
  const lastCol = fullCol === -1 ? find(RE.last) : -1;
  const extCol = find(RE.extId);
  const posCol = find(RE.position);
  const locCol = find(RE.location);
  const nameOfRow = (r) => (fullCol !== -1 ? norm(r[fullCol]) : [norm(r[firstCol]), norm(r[lastCol])].filter(Boolean).join(" "));

  const pairs = [];
  head.forEach((h, i) => {
    if (RE.project.test(h) && !RE.percent.test(h)) {
      pairs.push({ p: i, pct: head[i + 1] !== undefined && RE.percent.test(head[i + 1]) ? i + 1 : null });
    }
  });

  const used = new Set([fullCol, firstCol, lastCol, extCol, ...pairs.map((x) => x.p), ...pairs.map((x) => x.pct)].filter((i) => i >= 0));
  const body = rows.slice(hi + 1).filter((r) => { const n = nameOfRow(r); return n && !isExample(n); });
  const candidates = head
    .map((h, i) => ({ i, head: h || "Стовпчик " + (i + 1), sample: norm(body[0] && body[0][i]) }))
    .filter((c) => !used.has(c.i) && c.sample);

  const list = [], rescaled = [];
  body.forEach((r) => {
    const name = nameOfRow(r);
    let alloc = null;
    if (pairs.length) {
      alloc = pairs
        .map(({ p, pct }) => ({ project: norm(r[p]), percent: pct === null ? NaN : Number(String(r[pct]).replace(",", ".").replace("%", "")) }))
        .filter((x) => x.project);
      if (!alloc.length) alloc = null;
      else if (alloc.length === 1) alloc[0].percent = 100;
      else {
        alloc = alloc.map((x) => ({ ...x, percent: Number.isFinite(x.percent) && x.percent > 0 ? x.percent : 0 }));
        const sum = alloc.reduce((s, x) => s + x.percent, 0);
        if (sum === 0) { alloc = alloc.map((x) => ({ ...x, percent: Math.round(100 / alloc.length) })); rescaled.push(name); }
        else if (Math.abs(sum - 100) > 0.01) { alloc = alloc.map((x) => ({ ...x, percent: Number(((x.percent * 100) / sum).toFixed(2)) })); rescaled.push(name); }
        const fix = 100 - alloc.reduce((s, x) => s + x.percent, 0);
        if (Math.abs(fix) > 0.001) alloc[0].percent = Number((alloc[0].percent + fix).toFixed(2));
      }
    }
    const raw = {};
    candidates.forEach((c) => (raw[c.i] = norm(r[c.i])));
    list.push({
      name, alloc, raw,
      extId: extCol !== -1 ? norm(r[extCol]) : "",
      position: posCol !== -1 ? norm(r[posCol]) : "",
      location: locCol !== -1 ? norm(r[locCol]) : "",
    });
  });

  const needProject = !pairs.length;
  const withProject = list.filter((x) => x.alloc).length;
  if (!needProject && withProject < list.length) warnings.push((list.length - withProject) + " рядків без проєкту — їх зарахуємо на обраний нижче.");
  if (rescaled.length) warnings.push("Розподіл не давав 100%, вирівняли пропорційно: " + rescaled.slice(0, 4).join(", ") + (rescaled.length > 4 ? " та ще " + (rescaled.length - 4) : ""));
  const key = (x) => (x.extId || x.name).toLowerCase();
  const dupes = list.map(key).filter((n, i, a) => a.indexOf(n) !== i);
  if (dupes.length) warnings.push("У файлі є повтори — лишиться останній рядок: " + uniq(dupes).slice(0, 4).join(", "));
  if (fullCol === -1 && firstCol !== -1 && lastCol !== -1) warnings.push("Ім'я і прізвище склеєні з двох стовпчиків.");
  if (extCol !== -1) warnings.push("Знайдено ідентифікатори — прив'яжемо людей за ними, тож перейменування нікого не задублює.");
  return { list, warnings, head, candidates, needProject };
}

const parseSimpleList = (rows) => (!rows.length ? [] : uniq(rows.slice(1).map((r) => norm(r[0])).filter((v) => v && !isExample(v))));

/* ─── спільне сховище ─────────────────────────────────────────────────────
   Дані лежать у спільному сховищі застосунку: усі, хто його відкриє,
   бачать той самий журнал. Записи звіряються за id та часом останньої
   правки, видалене позначається «надгробком», щоб не воскресало
   під час злиття з чужою копією. ───────────────────────────────────────── */
function isExpired(token) {
  try { return decodeJwt(token).exp * 1000 < Date.now() + 60000; } catch (e) { return true; }
}
function decodeJwt(token) {
  const p = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(decodeURIComponent(atob(p).split("").map((c) => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2)).join("")));
}

/* Іконки бічного меню (контурні, 18px). */
const ICONS = {
  moves: "M7 7h13M16 3l4 4-4 4M17 17H4M8 13l-4 4 4 4",
  sheet: "M4 4h16v16H4zM4 10h16M10 4v16",
  pay: "M3 6h18v12H3zM3 10h18M7 15h3",
  snap: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z",
  hr: "M3 20h18M6 20V10M11 20V4M16 20v-7M21 20V8",
  lists: "M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM22 19v-1a4 4 0 0 0-3-3.87M16 4.13a3 3 0 0 1 0 5.74",
  out: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  collapse: "M4 4h16v16H4zM9 4v16M16 9l-3 3 3 3",
  expand: "M4 4h16v16H4zM9 4v16M13 9l3 3-3 3",
};
function NavIcon({ name }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: "none" }}>
      <path d={ICONS[name] || ""} />
    </svg>
  );
}

export default function TransferDesk() {
  const today = todayISO();
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState("form");
  // Бічне меню можна згорнути до смуги з іконками; вибір запам'ятовується в цьому браузері.
  const [sideMin, setSideMin] = useState(false);
  useEffect(() => { try { setSideMin(localStorage.getItem("side-min") === "1"); } catch (e) { /* немає сховища */ } }, []);
  const toggleSide = () => setSideMin((v) => { try { localStorage.setItem("side-min", v ? "0" : "1"); } catch (e) { /* немає сховища */ } return !v; });
  // Остання відкрита вкладка кожного розділу — щоб повертатися туди, де був.
  const lastTab = useRef({});
  useEffect(() => {
    const sec = { form: "moves", journal: "moves", approve: "moves", req: "moves", loans: "moves", teams: "sheet", remind: "sheet", fin: "sheet", report: "sheet", snap: "snap", lists: "lists", pay: "pay" }[tab];
    if (sec) lastTab.current[sec] = tab;
  }, [tab]);
  const [user, setUser] = useState(null);

  const [employees, setEmployees] = useState(SEED_EMPLOYEES);
  const [projects, setProjects] = useState(SEED_PROJECTS);
  const [partners, setPartners] = useState(SEED_PARTNERS);
  const [reasons, setReasons] = useState(SEED_REASONS);
  const [transfers, setTransfers] = useState(SEED_TRANSFERS);
  const [admins, setAdmins] = useState([]);
  const [log, setLog] = useState([]);
  const [pms, setPms] = useState({});
  const [codes, setCodes] = useState({});
  // kv: час останньої правки кожного ключа в pms / codes / settings («pms:Назва»); дозволяє зливати їх по ключах, а не «локальне завжди виграє».
  const [kv, setKv] = useState({});
  const kvPrev = useRef(null);
  const [projectMeta, setProjectMeta] = useState({});
  const [teams, setTeams] = useState(SEED_TEAMS);
  const [entries, setEntries] = useState([]);
  const [period, setPeriod] = useState(periodOf(todayISO()));
  const [showHistory, setShowHistory] = useState(null);
  const [fin, setFin] = useState([]);
  // Довідник FPV — окремі люди поза PeopleForce, що входять у відомості ЗП (лише адміністратор).
  const [fpv, setFpv] = useState([]);
  // Факт по тимчасових і часткових переведеннях (окремий ключ на сервері, лише читання тут; підтверджені години змінюють теги).
  const [loans, setLoans] = useState([]);
  const [finMonth, setFinMonth] = useState(() => { const d = todayISO(); return { y: +d.slice(0, 4), m: +d.slice(5, 7) }; });
  const [finTeam, setFinTeam] = useState("all");
  const [finQuery, setFinQuery] = useState("");
  const [finPick, setFinPick] = useState({});
  // За який проміжок брати теги для ЗП: month — зведено за місяць, h1/h2 — половини, custom — свої дати.
  const [tagRange, setTagRange] = useState({ mode: "month", from: "", to: "" });
  const [repFile, setRepFile] = useState(null);
  const [repPick, setRepPick] = useState({ p: {}, e: {} });
  const repRef = useRef(null);
  const [zpReady, setZpReady] = useState(false);
  const [zpBusy, setZpBusy] = useState(false);
  // Підсумок останнього надсилання в Google Таблицю: хто не потрапив і чому.
  const [zpReport, setZpReport] = useState(null);
  const [settings, setSettings] = useState({ approvalMode: "give" });
  const [deleted, setDeleted] = useState({});
  const [approveNote, setApproveNote] = useState({});
  const [requests, setRequests] = useState([]);
  const [formReady, setFormReady] = useState(true);
  const [fromRequest, setFromRequest] = useState(null);
  const [syncAt, setSyncAt] = useState(null);
  const [syncState, setSyncState] = useState("ok");
  const [persistent, setPersistent] = useState(true);
  const offline = false;
  const stateRef = useRef(null);
  const tokenRef = useRef("");
  const lastSync = useRef("");
  const adopt = useRef(false);
  const inFlight = useRef(false);
  const syncAgain = useRef(false);

  const [loginName, setLoginName] = useState("");
  const [loginPick, setLoginPick] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [googleReady, setGoogleReady] = useState(false);
  const googleBtn = useRef(null);

  const [selectedId, setSelectedId] = useState("");
  const [cardId, setCardId] = useState(null);
  const [ident, setIdent] = useState(null); // { systems, byId } — акаунти співробітників у трекерах (лише адміністратор)
  const putIdent = (data) => setIdent({ systems: data.systems, byId: Object.fromEntries((data.people || []).map((p) => [p.id, p.accounts])) });
  const [editId, setEditId] = useState(null);
  const [edit, setEdit] = useState(null);
  const [editErrors, setEditErrors] = useState([]);
  const [query, setQuery] = useState("");
  const [dist, setDist] = useState([{ project: "", percent: 100 }]);
  const [effectiveDate, setEffectiveDate] = useState(plusDays(todayISO(), 14));
  const [temporary, setTemporary] = useState(false);
  const [returnDate, setReturnDate] = useState("");
  const [reason, setReason] = useState("Ротація за запитом команди");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState([]);
  const [toast, setToast] = useState(null);

  const [statusFilter, setStatusFilter] = useState("all");
  const [journalQuery, setJournalQuery] = useState("");
  const [showLog, setShowLog] = useState(false);
  const [snapDate, setSnapDate] = useState(todayISO());
  const [snapCmp, setSnapCmp] = useState("");
  const [snapQ, setSnapQ] = useState("");
  const [snapOpen, setSnapOpen] = useState({});
  const [openMonth, setOpenMonth] = useState(null);
  const [year, setYear] = useState(today.slice(0, 4));

  const [newEmp, setNewEmp] = useState("");
  const [newEmpPosition, setNewEmpPosition] = useState("");
  const [newEmpProject, setNewEmpProject] = useState("");
  const [newProject, setNewProject] = useState("");
  const [newPartner, setNewPartner] = useState("");
  const [newReason, setNewReason] = useState("");
  const [newTeam, setNewTeam] = useState("");
  const [openMember, setOpenMember] = useState(null);
  const [addMember, setAddMember] = useState({});
  const [compact, setCompact] = useState({});
  // Які команди розгорнуті в табелі: запам'ятовується в браузері. За замовчуванням усе згорнуто (єдина команда — розгорнута).
  const [openTeams, setOpenTeams] = useState({});
  const [finMenu, setFinMenu] = useState(false); // меню «Дії» у фін. обліку
  useEffect(() => { try { setOpenTeams(JSON.parse(localStorage.getItem("allocate-open-teams") || "{}")); } catch (e) { /* немає збереженого */ } }, []);
  const saveOpen = (n) => { try { localStorage.setItem("allocate-open-teams", JSON.stringify(n)); } catch (e) { /* ігноруємо */ } return n; };
  const [units, setUnits] = useState({}); // команда → "pct" | "h"; порожньо — за даними періоду
  const [sugg, setSugg] = useState({}); // команда → { loading, rows, tol, period } — пропозиція відсотків з годин трекерів
  const [listNote, setListNote] = useState("");
  const [book, setBook] = useState("emp");
  const [empQuery, setEmpQuery] = useState("");
  const [empSort, setEmpSort] = useState({ key: "name", dir: "asc" });
  const [empShown, setEmpShown] = useState(60);
  const [showGone, setShowGone] = useState(false);
  const [pf, setPf] = useState(null);
  const [pfBusy, setPfBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [preview, setPreview] = useState(null);
  const [importError, setImportError] = useState("");
  const fileRef = useRef(null);

  /* ── синхронізація з сервером ── */
  const snap = () => ({ employees, projects, partners, reasons, transfers, admins, log, deleted, pms, codes, projectMeta, teams, entries, fin, fpv, settings, kv });
  stateRef.current = snap();

  function applyState(d) {
    // Позначки часу правок PM, кодів і налаштувань: що прийшло з сервера, правкою не вважається.
    kvPrev.current = { pms: d.pms || {}, codes: d.codes || {}, settings: { approvalMode: "give", ...(d.settings || {}) } };
    setKv(d.kv || {});
    setEmployees(d.employees || []);
    setProjects(d.projects || []);
    setPartners(d.partners || []);
    setReasons((d.reasons || []).length ? d.reasons : SEED_REASONS);
    setTransfers((d.transfers || []).map((t) => ({ ...t, from: asAlloc(t.from), to: asAlloc(t.to) })));
    setAdmins(d.admins || []);
    setLog(d.log || []);
    setDeleted(d.deleted || {});
    setPms(d.pms || {});
    setCodes(d.codes || {});
    setProjectMeta(d.projectMeta || {});
    setTeams((d.teams || []).length || d._view === "hrd" ? (d.teams || []) : SEED_TEAMS);
    setEntries(d.entries || []);
    setFin(d.fin || []);
    setFpv(d.fpv || []);
    setSettings({ approvalMode: "give", ...(d.settings || {}) });
    if (Array.isArray(d._loans)) setLoans(d._loans);
  }

  useEffect(() => {
    try {
      const saved = localStorage.getItem("transfers-user");
      if (saved) {
        const u = JSON.parse(saved);
        if (!u.token || !isExpired(u.token)) { setUser(u); tokenRef.current = u.token || ""; }
        else localStorage.removeItem("transfers-user");
      }
    } catch (e) { /* немає збереженого входу */ }
    setReady(true);
  }, []);

  function onApiError(e) {
    console.error(e);
    if (e && e.status === 401) { setLoginError("Сесія завершилась — увійдіть ще раз."); signOut(); return; }
    setSyncState("error");
    if (e && e.status === 403) setToast("Сервер відхилив правку: " + (e.message || "немає прав"));
  }

  useEffect(() => {
    if (!ready || !deskUser(user)) return;
    (async () => {
      try {
        const sentAt = Date.now();
        const remote = await api.get({ token: tokenRef.current, name: user.name });
        learnClock(remote._now, sentAt);
        setPersistent(remote._persistent !== false);
        adoptServer(remote);
        if ((remote.employees || []).length) setSelectedId(remote.employees[0].id);
        setSyncAt(new Date()); setSyncState("ok");
      } catch (e) { onApiError(e); }
    })();
  }, [ready, user]);

  /* Синхронізація. lastSync — знімок стану, який збігається з сервером.
     Після застосування відповіді сервера наступний рендер лише запам'ятовує
     новий знімок (adopt), а не шле його назад — інакше виходить нескінченний
     цикл PUT, і кожна відповідь перезаписує цифри, які людина саме вводить. */
  function adoptServer(d) { applyState(d); adopt.current = true; }

  async function syncNow(silent) {
    if (!deskUser(user)) return;
    if (inFlight.current) { syncAgain.current = true; return; }
    inFlight.current = true;
    const sent = JSON.stringify(stateRef.current);
    try {
      if (!silent) setSyncState("saving");
      const sentAt = Date.now();
      const merged = await api.put({ token: tokenRef.current, name: user.name }, stateRef.current);
      learnClock(merged._now, sentAt);
      if (JSON.stringify(stateRef.current) === sent) {
        adoptServer(merged);
      } else {
        // Поки йшов запит, людина щось змінила: її свіжіші правки лишаються,
        // чужі зміни з сервера підтягуються, і за мить відправляємо ще раз.
        applyState(mergeState(stateRef.current, merged));
        syncAgain.current = true;
      }
      setSyncAt(new Date()); setSyncState("ok");
    } catch (e) { onApiError(e); }
    finally {
      inFlight.current = false;
      if (syncAgain.current) { syncAgain.current = false; setTimeout(() => syncNow(true), 400); }
    }
  }

  useEffect(() => {
    if (!ready || !deskUser(user)) return;
    const cur = JSON.stringify(snap());
    if (adopt.current) { adopt.current = false; lastSync.current = cur; return; }
    if (cur === lastSync.current) return;
    const id = setTimeout(() => syncNow(false), 700);
    return () => clearTimeout(id);
  }, [employees, projects, partners, reasons, transfers, admins, log, deleted, pms, codes, projectMeta, teams, entries, fin, fpv, settings, kv, ready, user]);

  useEffect(() => {
    const cur = { pms, codes, settings };
    const prev = kvPrev.current;
    kvPrev.current = cur;
    if (!prev) return;
    const ts = nowISO(), upd = {};
    ["pms", "codes", "settings"].forEach((name) => {
      const a = cur[name] || {}, b = prev[name] || {};
      new Set([...Object.keys(a), ...Object.keys(b)]).forEach((k) => { if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) upd[name + ":" + k] = ts; });
    });
    if (Object.keys(upd).length) setKv((p) => ({ ...p, ...upd }));
  }, [pms, codes, settings]);

  useEffect(() => {
    if (!ready || !deskUser(user)) return;
    const id = setInterval(() => { if (!document.hidden) syncNow(true); }, 60000);
    return () => clearInterval(id);
  }, [ready, user]);

  // Заявки з Google Форми: при вході, щохвилини й при відкритті вкладки.
  useEffect(() => {
    if (!ready || roleOf(user) !== "admin") return;
    loadRequests(); loadPf();
    const id = setInterval(() => { if (!document.hidden) loadRequests(); }, 60000);
    return () => clearInterval(id);
  }, [ready, user]);
  useEffect(() => { if (tab === "req") loadRequests(); }, [tab]);
  useEffect(() => { if (tab === "fin") loadZp(); }, [tab, user]);
  useEffect(() => { if (tab === "lists" && book === "emp") loadPf(); }, [tab, book, user]);

  const tomb = (key) => setDeleted((d) => ({ ...d, [key]: nowISO() }));
  const untomb = (key) => setDeleted((d) => { const n = { ...d }; delete n[key]; return n; });

  useEffect(() => {
    if (!ready) return;
    try {
      if (user) localStorage.setItem("transfers-user", JSON.stringify(user));
      else localStorage.removeItem("transfers-user");
    } catch (e) { /* приватний режим браузера */ }
  }, [user, ready]);

  useEffect(() => { if (!toast) return; const id = setTimeout(() => setToast(null), 4500); return () => clearTimeout(id); }, [toast]);
  useEffect(() => { if (listNote) { const id = setTimeout(() => setListNote(""), 5000); return () => clearTimeout(id); } }, [listNote]);
  useEffect(() => {
    const h = (e) => { if (e.key === "Escape") setCardId(null); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  /* Google Identity Services — вмикається, коли заданий GOOGLE_CLIENT_ID */
  useEffect(() => {
    if (!GOOGLE_CLIENT_ID || user || !ready) return;
    const done = () => {
      if (!window.google?.accounts?.id) return;
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: (res) => {
          try {
            const p = decodeJwt(res.credential);
            if (ALLOWED_DOMAIN && p.hd !== ALLOWED_DOMAIN) {
              setLoginError("Увійти можна лише з акаунта @" + ALLOWED_DOMAIN + ".");
              return;
            }
            signIn({ name: p.name || p.email, email: p.email || "", source: "google", token: res.credential, isAdmin: false });
          } catch (e) { setLoginError("Не вдалося розібрати відповідь Google."); }
        },
      });
      if (googleBtn.current) window.google.accounts.id.renderButton(googleBtn.current, { theme: "outline", size: "large", text: "signin_with", locale: "uk" });
      setGoogleReady(true);
    };
    if (window.google?.accounts?.id) { done(); return; }
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true; s.onload = done;
    s.onerror = () => setLoginError("Скрипт Google не завантажився — перевірте домен у Cloud Console.");
    document.body.appendChild(s);
  }, [ready, user]);

  function pushLog(action, details) {
    setLog((p) => [{ id: uid("l"), at: new Date().toISOString(), who: user?.name || "—", email: user?.email || "", action, details }, ...p].slice(0, 300));
  }
  function signIn(u) {
    tokenRef.current = u.token || "";
    setUser({ ...u, signedInAt: new Date().toISOString() });
    setLoginError("");
  }
  function signOut() { tokenRef.current = ""; setUser(null); setLoginPick(""); setLoginName(""); lastSync.current = ""; adopt.current = false; }

  /* ─── права ─────────────────────────────────────────────────────────────
     Розмежування працює в інтерфейсі: воно захищає від випадкових правок
     чужих записів, але не від того, хто відкриє консоль браузера. Справжній
     захист дає бекенд, який перевіряє, хто робить запит. Хто адміністратор,
     а хто — відповідальний лише за свою команду, вирішується на сервері за
     обліковим записом (lib/users.js), а не тут. ─────────────────────────── */
  const role = roleOf(user);
  const isAdmin = role === "admin";
  useEffect(() => { if (book === "notrack") setIdent(null); }, [book]); // після імпорту у «Трекерах» картка перечитає акаунти
  useEffect(() => {
    if (!isAdmin || !tokenRef.current || ident || !((tab === "lists" && book === "emp") || cardId)) return;
    identityCall(tokenRef.current, "GET").then(putIdent).catch(() => {});
  }, [isAdmin, tab, book, cardId, ident]);
  const isHrd = role === "hrd";
  const isAcc = role === "accountant";
  // Бухгалтер працює лише у відомостях ЗП.
  useEffect(() => { if (isAcc && tab !== "pay" && tab !== "lists") setTab("pay"); }, [isAcc, tab]);
  useEffect(() => { if (isAcc && !["emp", "legal", "fpv"].includes(book)) setBook("legal"); }, [isAcc, book]);
  const allPMs = useMemo(() => uniq(Object.values(pms).flatMap(pmList)), [pms]);
  const isPMof = (project) => !!user && isPm(pms[project], user.name);
  const canDecide = (a) => isAdmin || isPMof(a.project);
  const owns = (t) => !!user && ((t.partnerEmail && user.email && t.partnerEmail === user.email)
    || (t.partner || "").toLowerCase() === user.name.toLowerCase());
  const canCancel = (t) => owns(t) || isAdmin;
  const canDelete = () => isAdmin;
  const denied = (what) => { setToast("Немає прав: " + what + ". Попросіть автора запису або адміністратора."); };

  const employee = employees.find((e) => e.id === selectedId) || employees.find((e) => workingOn(e, today)) || employees[0];
  const currentAlloc = employee ? allocAt(employee, transfers, today) : [];
  const nameOf = (t) => employees.find((e) => e.id === t.employeeId)?.name || t.employeeName || "—";
  const cardEmp = employees.find((e) => e.id === cardId);

  const allProjects = useMemo(() => {
    const s = new Set(projects.filter((p) => p !== "Бенч"));
    employees.forEach((e) => asAlloc(e.base).forEach((x) => x.project && s.add(x.project)));
    transfers.forEach((t) => [...asAlloc(t.from), ...asAlloc(t.to)].forEach((x) => x.project && s.add(x.project)));
    // Порядок — як у довіднику проєктів (його задає адміністратор стрілками).
    return orderProjects([...projects.filter((p) => p !== "Бенч"), ...Array.from(s).filter((p) => !projects.includes(p)).sort((a, b) => a.localeCompare(b, "uk"))], projectMeta);
  }, [projects, employees, transfers, projectMeta]);
  const offProject = (p) => isInactive(projectMeta, p);
  const activeProjects = allProjects.filter((p) => !offProject(p));

  const allReasons = useMemo(
    () => uniq([...reasons, ...transfers.map((t) => t.reason)]).sort((a, b) => a.localeCompare(b, "uk")),
    [reasons, transfers]
  );

  const bookRows = useMemo(() => {
    const q = empQuery.trim().toLowerCase();
    const val = (e) => empSort.key === "position" ? (e.position || "")
      : empSort.key === "project" ? allocText(allocAt(e, transfers, today)) : e.name;
    return employees
      .filter((e) => showGone || workingOn(e, today))
      .filter((e) => !q || (e.name + " " + (e.position || "") + " " + (e.department || "") + " " + (e.extId || "") + " " + allocText(allocAt(e, transfers, today))).toLowerCase().includes(q))
      .sort((a, b) => val(a).localeCompare(val(b), "uk") * (empSort.dir === "asc" ? 1 : -1));
  }, [employees, transfers, empQuery, empSort, today, showGone]);
  const goneCount = employees.filter((e) => !workingOn(e, today)).length;

  const roster = employees.filter((e) => {
    if (!workingOn(e, today)) return false; // звільнених не переводимо
    const q = query.trim().toLowerCase();
    return !q || (e.name + " " + (e.position || "") + " " + (e.extId || "") + " " + allocText(allocAt(e, transfers, today))).toLowerCase().includes(q);
  });
  const pending = useMemo(
    () => transfers.find((t) => employee && t.employeeId === employee.id && !t.cancelled && t.effectiveDate >= today),
    [transfers, employee, today]
  );

  const total = dist.reduce((s, r) => s + (Number(r.percent) || 0), 0);
  const setRow = (i, patch) => setDist((d) => d.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const addRow = () => setDist((d) => {
    const n = d.length + 1, even = Math.floor(100 / n);
    const rows = [...d, { project: "", percent: 0 }].map((r) => ({ ...r, percent: even }));
    rows[0].percent = 100 - even * (n - 1);
    return rows;
  });
  const dropRow = (i) => setDist((d) => { const rows = d.filter((_, j) => j !== i); if (rows.length === 1) rows[0].percent = 100; return rows; });
  const evenOut = () => setDist((d) => { const even = Math.floor(100 / d.length); return d.map((r, i) => ({ ...r, percent: i === 0 ? 100 - even * (d.length - 1) : even })); });
  const resetDist = () => setDist([{ project: "", percent: 100 }]);

  function submit() {
    const e = [];
    const rows = dist.map((r) => ({ project: r.project.trim(), percent: Number(r.percent) || 0 })).filter((r) => r.project || r.percent);
    if (!employee) e.push("Оберіть співробітника у списку ліворуч.");
    if (rows.some((r) => !r.project)) e.push("У кожному рядку розподілу має бути проєкт.");
    if (rows.some((r) => r.percent <= 0)) e.push("Відсоток на кожному проєкті має бути більшим за нуль.");
    if (new Set(rows.map((r) => r.project)).size !== rows.length) e.push("Один проєкт повторюється двічі — об'єднайте рядки.");
    rows.filter((r) => offProject(r.project) && !currentAlloc.some((c) => c.project === r.project)).forEach((r) => e.push("Проєкт «" + r.project + "» неактивний — на нього вже не переводять."));
    if (total !== 100) e.push("Розподіл має давати рівно 100%, зараз " + round2(total) + "%.");
    if (rows.length && sameAlloc(rows, currentAlloc)) e.push("Новий розподіл збігається з поточним.");
    if (!effectiveDate) e.push("Вкажіть дату переведення.");
    if (temporary) {
      if (!returnDate) e.push("Для тимчасового переведення потрібна дата повернення.");
      else if (returnDate <= effectiveDate) e.push("Дата повернення має бути пізнішою за дату переведення.");
    }
    if (!reason.trim()) e.push("Вкажіть підставу.");
    setErrors(e);
    if (e.length) return;
    const newId = uid("t");
    setTransfers((p) => [{
      id: newId, employeeId: employee.id, employeeName: employee.name,
      ...(fromRequest ? { requestId: fromRequest.id, requestedBy: fromRequest.requester || fromRequest.email } : {}),
      from: currentAlloc, to: rows, effectiveDate,
      temporary, returnDate: temporary ? returnDate : "",
      reason: reason.trim(), note: note.trim(),
      approvals: fromRequest && fromRequest.approvals ? carryApprovals(approvalsFor(currentAlloc, rows, pms), fromRequest.approvals) : approvalsFor(currentAlloc, rows, pms),
      partner: user.name, partnerEmail: user.email || "",
      createdAt: nowISO(), updatedAt: nowISO(), cancelled: false,
    }, ...p]);
    const r = reason.trim();
    if (!reasons.some((x) => x.toLowerCase() === r.toLowerCase())) {
      setReasons((p) => [...p, r]); untomb("r:" + r);
      pushLog("додав підставу", r);
    }
    pushLog("створив переведення", employee.name + ": " + allocText(currentAlloc) + " → " + allocText(rows) + " з " + fmt(effectiveDate));
    setToast(employee.name + ": " + allocText(rows) + " з " + fmt(effectiveDate));
    resetDist(); setNote("");
    if (fromRequest) { decideRequest(fromRequest, "done", newId); setFromRequest(null); }
  }

  /* ─── заявки з Google Форми ─────────────────────────────────────────── */
  async function callRequests(method, body) {
    const res = await fetch("/api/requests", {
      method, cache: "no-store",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + tokenRef.current },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
    return data;
  }
  async function loadRequests() {
    if (!user || roleOf(user) !== "admin") return;
    try { const d = await callRequests("GET"); setRequests(d.requests || []); setFormReady(d.formReady !== false); }
    catch (e) { /* заявки не критичні — спробуємо наступного разу */ }
  }
  async function callPf(method, body) {
    const res = await fetch("/api/peopleforce", { method, cache: "no-store",
      headers: { Authorization: "Bearer " + tokenRef.current, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && !data.last) throw new Error(data.error || "HTTP " + res.status);
    return data;
  }
  // Підтягнути стан після змін, які зробив сервер, не загубивши ще не надіслані правки.
  async function pullServer() {
    const sentAt = Date.now();
    const remote = await api.get({ token: tokenRef.current, name: user.name });
    learnClock(remote._now, sentAt);
    applyState(mergeState(stateRef.current, remote));
    if (Array.isArray(remote._loans)) setLoans(remote._loans);
  }
  async function decidePf(action, body) {
    try {
      const d = await callPf("POST", { action, ...body });
      setPf((p) => ({ ...(p || {}), changes: d.changes || [], buMap: d.buMap || {} }));
      if (action === "confirm") {
        await pullServer();
        const it = d.item || {};
        setToast(it.name + ": підтверджено" + (it.transferId ? " · переведення з " + fmt(it.effectiveDate) + " · тег " + (it.tagBefore || "—") + " → " + (it.tagAfter || "—") : ""));
      } else setToast(action === "dismiss" ? "Зміну відхилено." : "Зміну повернуто в роботу.");
    } catch (e) { setToast("PeopleForce: " + e.message); }
  }
  async function loadPf() {
    if (!user || roleOf(user) !== "admin") return;
    try { setPf(await callPf("GET")); } catch (e) { /* не критично */ }
  }
  async function syncPf() {
    setPfBusy(true);
    try {
      const d = await callPf("POST");
      setPf(d);
      if (d.last && d.last.ok) {
        const sentAt = Date.now();
        const remote = await api.get({ token: tokenRef.current, name: user.name });
        learnClock(remote._now, sentAt);
        adoptServer(remote);
        setToast((d.last.counts.removed ? "Прибрано дублів: " + d.last.counts.removed + ". " : "") + "Синхронізація: нових " + d.last.counts.added + ", оновлено " + d.last.counts.updated + ", звільнено " + d.last.counts.left +
          (d.last.counts.changes ? ", змін посади / БЮ " + d.last.counts.changes + " — чекають на підтвердження" : "") + ".");
      } else setToast("PeopleForce: " + ((d.last && d.last.error) || "не вдалося"));
    } catch (e) { setToast("PeopleForce: " + e.message); }
    finally { setPfBusy(false); }
  }
  async function decideRequest(r, status, transferId, comment) {
    try { const d = await callRequests("PATCH", { id: r.id, status, transferId: transferId || "", comment: comment || "" }); setRequests(d.requests || []); }
    catch (e) { setToast("Не вдалося оновити заявку: " + e.message); }
  }
  function takeRequest(r) {
    if (donorState(r.approvals) === "rejected") {
      const no = (r.approvals || []).filter((a) => a.status === "rejected").map((a) => a.project + (a.comment ? " — «" + a.comment + "»" : "")).join("; ");
      if (!window.confirm("PM проєкту-донора заперечує: " + no + ".\nВсе одно створити переведення?")) return;
    }
    const emp = employees.find((e) => e.id === r.employeeId) || employees.find((e) => e.name.trim().toLowerCase() === r.employee.trim().toLowerCase());
    if (emp) setSelectedId(emp.id);
    setDist(r.alloc.map((x) => ({ project: x.project, percent: x.percent })));
    setEffectiveDate(r.effectiveDate);
    setTemporary(!!r.temporary);
    setReturnDate(r.returnDate || "");
    if (r.reason) setReason(r.reason);
    setNote([r.note, r.agreedWith ? "Погоджено з: " + r.agreedWith : "", "Заявка від " + (r.requester || r.email) + (r.email && r.requester ? " (" + r.email + ")" : "")].filter(Boolean).join(" · "));
    setErrors(emp ? [] : ["«" + r.employee + "» немає в довіднику — оберіть людину у списку ліворуч."]);
    setFromRequest(r);
    setTab("form");
  }
  function rejectRequest(r) {
    const why = window.prompt("Чому відхиляєте заявку щодо «" + r.employee + "»? (побачить і заявник)", "");
    if (why === null) return;
    decideRequest(r, "rejected", "", why);
  }
  const newRequests = requests.filter((r) => r.status === "new");
  function toggleCancel(t) {
    if (!canCancel(t)) return denied("скасувати чуже переведення");
    setTransfers((p) => p.map((x) => (x.id === t.id ? { ...x, cancelled: !x.cancelled, updatedAt: nowISO() } : x)));
    pushLog(t.cancelled ? "відновив переведення" : "скасував переведення", nameOf(t) + ", " + fmt(t.effectiveDate));
  }
  function removeTransfer(t) {
    if (!canDelete()) return denied("видалити запис назавжди — це може лише адміністратор");
    setTransfers((p) => p.filter((x) => x.id !== t.id));
    tomb("t:" + t.id);
    pushLog("видалив переведення", nameOf(t) + ", " + fmt(t.effectiveDate) + " → " + allocText(t.to));
  }

  function openEdit(t) {
    if (!canCancel(t)) return denied("редагувати чуже переведення");
    setEditId(t.id);
    setEditErrors([]);
    setEdit({
      dist: asAlloc(t.to).map((x) => ({ ...x })),
      effectiveDate: t.effectiveDate, temporary: !!t.temporary, returnDate: t.returnDate || "",
      reason: t.reason, note: t.note || "",
    });
  }
  const editTotal = edit ? edit.dist.reduce((s, r) => s + (Number(r.percent) || 0), 0) : 0;
  const setEditRow = (i, patch) => setEdit((d) => ({ ...d, dist: d.dist.map((r, j) => (j === i ? { ...r, ...patch } : r)) }));
  const addEditRow = () => setEdit((d) => {
    const n = d.dist.length + 1, even = Math.floor(100 / n);
    const rows = [...d.dist, { project: "", percent: 0 }].map((r) => ({ ...r, percent: even }));
    rows[0].percent = 100 - even * (n - 1);
    return { ...d, dist: rows };
  });
  const dropEditRow = (i) => setEdit((d) => {
    const rows = d.dist.filter((_, j) => j !== i);
    if (rows.length === 1) rows[0].percent = 100;
    return { ...d, dist: rows };
  });

  function saveEdit() {
    const t = transfers.find((x) => x.id === editId);
    if (!t || !edit) return;
    const rows = edit.dist.map((r) => ({ project: r.project.trim(), percent: Number(r.percent) || 0 })).filter((r) => r.project || r.percent);
    const e = [];
    if (rows.some((r) => !r.project)) e.push("У кожному рядку розподілу має бути проєкт.");
    if (rows.some((r) => r.percent <= 0)) e.push("Відсоток має бути більшим за нуль.");
    if (new Set(rows.map((r) => r.project)).size !== rows.length) e.push("Один проєкт повторюється двічі.");
    if (editTotal !== 100) e.push("Розподіл має давати рівно 100%, зараз " + round2(editTotal) + "%.");
    if (!edit.effectiveDate) e.push("Вкажіть дату переведення.");
    if (edit.temporary) {
      if (!edit.returnDate) e.push("Для тимчасового переведення потрібна дата повернення.");
      else if (edit.returnDate <= edit.effectiveDate) e.push("Дата повернення має бути пізнішою за дату переведення.");
    }
    if (!edit.reason.trim()) e.push("Вкажіть підставу.");
    setEditErrors(e);
    if (e.length) return;

    const changes = [];
    if (!sameAlloc(rows, t.to)) changes.push(allocText(t.to) + " → " + allocText(rows));
    if (edit.effectiveDate !== t.effectiveDate) changes.push("дата " + fmt(t.effectiveDate) + " → " + fmt(edit.effectiveDate));
    if (edit.temporary !== !!t.temporary || (edit.temporary && edit.returnDate !== t.returnDate))
      changes.push(edit.temporary ? "тимчасове до " + fmt(edit.returnDate) : "стало постійним");
    if (edit.reason.trim() !== t.reason) changes.push("підстава: " + edit.reason.trim());
    if (!changes.length) { setEditId(null); setEdit(null); return; }

    const keepApprovals = sameAlloc(rows, t.to);
    setTransfers((p) => p.map((x) => (x.id === t.id ? {
      ...x, to: rows, effectiveDate: edit.effectiveDate,
      approvals: keepApprovals ? (x.approvals || []) : approvalsFor(t.from, rows, pms),
      temporary: edit.temporary, returnDate: edit.temporary ? edit.returnDate : "",
      reason: edit.reason.trim(), note: edit.note.trim(),
      editedBy: user.name, editedAt: nowISO(), updatedAt: nowISO(),
    } : x)));
    const r = edit.reason.trim();
    if (!reasons.some((x) => x.toLowerCase() === r.toLowerCase())) { setReasons((pr) => [...pr, r]); untomb("r:" + r); }
    pushLog("змінив переведення", nameOf(t) + ": " + changes.join("; "));
    setToast("Запис оновлено: " + changes.join("; "));
    setEditId(null); setEdit(null);
  }

  // У табелі періоду — лише ті, хто ще працював на його початок.
  const teamMembers = (id) => employees.filter((e) => inTeamOn(e, id, periodStart(period)));
  const pKey = periodKey(period.y, period.m, period.half);
  const entryId = (empId, key) => "en_" + key + "_" + empId;
  // Парттайм: запис лежить у другій половині місяця (16–кінець), перша половина читає його ж.
  const empById = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const entryOf = (empId, key) => entries.find((x) => x.id === entryId(empId, entryKey(empById.get(empId), key)));
  const partRO = (empId) => entryKey(empById.get(empId), pKey) !== pKey;
  const allocIn = (empId, key) => (entryOf(empId, key) || {}).alloc || [];
  /* Підтверджені години позичання за половину місяця: частка проєкту-позичальника =
     години ÷ усі години людини за період (з табеля в годинах, інакше норма), решта — пропорційно. */
  // Факт скасованого переведення тег не змінює.
  const loanIdx = useMemo(() => {
    // Факт враховуємо, лише поки він відповідає переведенню (не скасоване й не змінене так, що запис «осиротів»).
    const byT = new Map(transfers.map((t) => [t.id, t]));
    return confirmedIndex(loans.filter((l) => !l.transferId || loanFits(l, byT.get(l.transferId))));
  }, [loans, transfers]);
  const loanAdj = (empId, key, alloc) => {
    const list = loanIdx.get(empId + "|" + key);
    if (!list || !list.length) return { alloc, applied: false, text: "" };
    const x = entryOf(empId, key);
    const r = applyLoans(alloc, list, hasHours(x) ? hoursTotal(x.hours) : normHours(key));
    return { alloc: r.applied ? r.alloc : alloc, applied: r.applied, text: loanText(list) };
  };
  const personAlloc = (e) => allocIn(e.id, pKey);
  const isSubmitted = (t, key) => !!((t.submitted || {})[key || pKey]);

  function setCell(empId, project, value) {
    if (partRO(empId)) return;
    const n = value === "" ? 0 : Number(value);
    if (!Number.isFinite(n)) return;
    const v = Math.max(0, Math.min(100, n));
    setEntries((p) => {
      const id = entryId(empId, pKey), old = p.find((x) => x.id === id);
      const rows = (old ? old.alloc : []).map((r) => (r.project === project ? { ...r, percent: v } : r)).filter((r) => r.percent > 0);
      if (v > 0 && !rows.some((r) => r.project === project)) rows.push({ project, percent: v });
      // Внесли відсотки — години рядка більше не діють.
      const next = { id, periodKey: pKey, employeeId: empId, alloc: rows, ...(old && Number(old.overtime) > 0 ? { overtime: old.overtime } : {}), updatedAt: nowISO(), updatedBy: user ? user.name : "" };
      return old ? p.map((x) => (x.id === id ? next : x)) : [...p, next];
    });
  }
  // Підставити в табель розподіл за переведеннями (пропорційно дням періоду).
  function applyMoves(empId, alloc) {
    if (partRO(empId)) return;
    setEntries((p) => {
      const id = entryId(empId, pKey), old = p.find((x) => x.id === id);
      const next = { id, periodKey: pKey, employeeId: empId, alloc: alloc.map((r) => ({ ...r })), ...(old && Number(old.overtime) > 0 ? { overtime: old.overtime } : {}), updatedAt: nowISO(), updatedBy: user ? user.name : "" };
      return old ? p.map((x) => (x.id === id ? next : x)) : [...p, next];
    });
    const e = employees.find((x) => x.id === empId);
    pushLog("підставив розподіл за переведеннями", (e ? e.name : empId) + ": " + allocText(alloc));
  }
  function setHoursCell(empId, project, value) {
    if (partRO(empId)) return;
    const n = value === "" ? 0 : Number(value);
    if (!Number.isFinite(n)) return;
    const v = Math.max(0, Math.min(MAX_HOURS, n));
    setEntries((p) => {
      const id = entryId(empId, pKey), old = p.find((x) => x.id === id);
      // Нуль лишаємо, поки людина друкує (напр. «0.5»); порожня клітинка — проєкт прибирається.
      let hrs = (hasHours(old) ? old.hours : []).map((h) => (h.project === project ? { ...h, hours: v } : h));
      if (value === "") hrs = hrs.filter((h) => h.project !== project);
      else if (!hrs.some((h) => h.project === project)) hrs.push({ project, hours: v });
      const next = { id, periodKey: pKey, employeeId: empId, hours: hrs, alloc: hoursToAlloc(hrs), ...(old && Number(old.overtime) > 0 ? { overtime: old.overtime } : {}), updatedAt: nowISO(), updatedBy: user ? user.name : "" };
      return old ? p.map((x) => (x.id === id ? next : x)) : [...p, next];
    });
  }
  // Овертайм (год) людини за період; вноситься лише для тих, у кого в картці стоїть «овертайм дозволено».
  function setOvertimeCell(empId, value) {
    if (partRO(empId)) return;
    const n = value === "" ? 0 : Number(value);
    if (!Number.isFinite(n)) return;
    const v = Math.max(0, Math.min(MAX_OVERTIME, n));
    setEntries((p) => {
      const id = entryId(empId, pKey), old = p.find((x) => x.id === id);
      const { overtime: _o, ...rest } = old || {};
      const next = { ...rest, id, periodKey: pKey, employeeId: empId, alloc: (old && old.alloc) || [], ...(v > 0 ? { overtime: v } : {}), updatedAt: nowISO(), updatedBy: user ? user.name : "" };
      return old ? p.map((x) => (x.id === id ? next : x)) : [...p, next];
    });
  }
  const overtimeValue = (empId) => { const x = entryOf(empId, pKey); return x && Number(x.overtime) > 0 ? x.overtime : ""; };
  const hoursIn = (empId, key) => { const x = entryOf(empId, key || pKey); return hasHours(x) ? x.hours : []; };
  const hoursValue = (empId, project) => { const h = hoursIn(empId).find((x) => x.project === project); return h ? h.hours : ""; };
  const unitOf = (t) => units[t.id] || (teamMembers(t.id).some((e) => hasHours(entryOf(e.id, pKey))) ? "h" : "pct");
  const cellValue = (empId, project) => {
    const r = allocIn(empId, pKey).find((x) => x.project === project);
    return r ? r.percent : "";
  };
  const rowTotal = (empId) => allocIn(empId, pKey).reduce((a, r) => a + (Number(r.percent) || 0), 0);
  const colTotal = (teamId, project) => teamMembers(teamId).reduce((a, e) => a + (Number(cellValue(e.id, project)) || 0), 0);
  const filledIn = (id) => teamMembers(id).filter((e) => rowTotal(e.id) > 0).length;

  /* Колонки табеля — це активні проєкти в порядку довідника.
     Нічого додавати руками не треба: з'явився проєкт — з'явилась колонка. */
  const orderedProjects = allProjects;

  function teamColumns(t) {
    const used = new Set();
    teamMembers(t.id).forEach((e) => entries.filter((x) => x.employeeId === e.id)
      .forEach((x) => (x.alloc || []).forEach((r) => r.percent > 0 && used.add(r.project))));
    const now = new Set();
    teamMembers(t.id).forEach((e) => allocIn(e.id, pKey).forEach((r) => r.percent > 0 && now.add(r.project)));
    // За замовчуванням — лише проєкти, де в команди вже були відсотки. Нова команда бачить усі активні.
    if ((compact[t.id] ?? true) && used.size) return uniq([...orderedProjects.filter((p) => used.has(p)), ...used]).filter((p) => !offProject(p) || now.has(p));
    // Неактивний проєкт лишається колонкою, лише якщо в цьому періоді на ньому вже є відсотки.
    return uniq([...orderedProjects.filter((p) => !offProject(p) || now.has(p)), ...used].filter((p) => !offProject(p) || now.has(p)));
  }

  function copyPrevPeriod(t) {
    if (!canEditTeam(t)) return denied("вносити відсотки команди «" + t.name + "»");
    if (isSubmitted(t)) return setToast("Період уже поданий — спершу відкрийте його.");
    const prev = periodKey(...(() => { const x = shiftPeriod(period, -1); return [x.y, x.m, x.half]; })());
    const add = [];
    teamMembers(t.id).forEach((e) => {
      if (partRO(e.id)) return;
      // Парттайм подається раз на місяць: для нього «попередній» — друга половина минулого місяця.
      const pk = e.partTime ? periodKey(...(() => { const x = shiftPeriod(period, -2); return [x.y, x.m, x.half]; })()) : prev;
      const src = allocIn(e.id, pk);
      const srcH = hoursIn(e.id, pk);
      if (src.length && !rowTotal(e.id)) add.push({ id: entryId(e.id, pKey), periodKey: pKey, employeeId: e.id, alloc: src.map((r) => ({ ...r })),
        ...(srcH.length ? { hours: srcH.map((h) => ({ ...h })) } : {}), updatedAt: nowISO(), updatedBy: user ? user.name : "" });
    });
    if (!add.length) return setToast("Немає що переносити: попередній період порожній або цей уже заповнений.");
    setEntries((p) => [...p.filter((x) => !add.some((a) => a.id === x.id)), ...add]);
    pushLog("переніс розподіл з попереднього періоду", t.name + ", " + add.length + " " + plural(add.length, "людина", "людини", "людей"));
    setToast("Перенесли " + add.length + " " + plural(add.length, "рядок", "рядки", "рядків"));
  }
  /* Пропозиція з годин: беремо факт з трекерів за період (Звірка → завантажені години), рахуємо з нього відсотки
     й показуємо поруч із тим, що вже внесено. Нічого не пишеться, доки адміністратор не натисне «Застосувати». */
  async function openSuggest(t) {
    if (!canEditTeam(t)) return denied("вносити відсотки команди «" + t.name + "»");
    if (isSubmitted(t)) return setToast("Період уже поданий — спершу відкрийте його.");
    const key = pKey;
    setSugg((m) => ({ ...m, [t.id]: { loading: true, rows: [], key } }));
    try {
      const d = await reconCall(tokenRef.current, "GET", null, key);
      if (!d.hours) { setSugg((m) => { const n = { ...m }; delete n[t.id]; return n; }); return setToast("За " + periodLabel(period) + " годин ще не завантажено. Спершу завантажте файл: Переведення → Звірка PM → «Відсотки з годин трекерів», крок 2."); }
      const byEmp = {};
      (d.rows || []).forEach((r) => { if (r.trackerHours > 0) (byEmp[r.employeeId] = byEmp[r.employeeId] || []).push({ project: r.project, hours: r.trackerHours }); });
      const tol = (d.cfg && d.cfg.tol) || 10;
      const rows = [];
      let noHours = 0;
      teamMembers(t.id).forEach((e) => {
        if (partRO(e.id)) return;
        const cur = allocIn(e.id, key);
        // Parabox і Posbox.pl — один проєкт під двома назвами: години йдуть у ту назву, що вже стоїть у людини.
        const isPl = (n) => n === "Parabox" || n === "Posbox.pl";
        const plName = (cur.find((r) => isPl(r.project)) || {}).project;
        const hours = (byEmp[e.id] || []).reduce((acc, h) => {
          const name = isPl(h.project) && plName ? plName : h.project;
          const f = acc.find((x) => x.project === name);
          if (f) f.hours += h.hours; else acc.push({ project: name, hours: h.hours });
          return acc;
        }, []);
        if (!hours.length) { noHours++; return; }
        const sug = hoursToAlloc(hours);
        const cm = {}, sm = {};
        cur.forEach((r) => { cm[r.project] = (cm[r.project] || 0) + r.percent; });
        sug.forEach((r) => { sm[r.project] = r.percent; });
        const diff = Math.max(0, ...uniq([...Object.keys(cm), ...Object.keys(sm)]).map((p) => Math.abs((cm[p] || 0) - (sm[p] || 0))));
        const pinned = cur.length === 1 && cur[0].percent >= 99.5 && sug.some((r) => r.project !== cur[0].project && r.percent >= tol);
        const state = !cur.length ? "new" : diff > tol ? "diff" : "same";
        rows.push({ id: e.id, name: e.name, hours, sug, cur, diff, pinned, state, pick: state !== "same" });
      });
      rows.sort((a, b) => (b.pinned - a.pinned) || ((a.state === "same") - (b.state === "same")) || b.diff - a.diff);
      setSugg((m) => ({ ...m, [t.id]: { loading: false, rows, tol, key, noHours } }));
    } catch (err) {
      setSugg((m) => { const n = { ...m }; delete n[t.id]; return n; });
      setToast(err.message || "Не вдалося отримати години.");
    }
  }
  function applySuggest(t) {
    const g = sugg[t.id];
    if (!g || !canEditTeam(t) || isSubmitted(t) || g.key !== pKey) return;
    const chosen = g.rows.filter((r) => r.pick && !partRO(r.id));
    if (!chosen.length) return setToast("Нічого не обрано.");
    setEntries((p) => {
      const ids = new Set(chosen.map((r) => entryId(r.id, pKey)));
      const add = chosen.map((r) => ({ id: entryId(r.id, pKey), periodKey: pKey, employeeId: r.id, hours: r.hours.map((h) => ({ ...h })), alloc: r.sug.map((x) => ({ ...x })), updatedAt: nowISO(), updatedBy: user ? user.name : "" }));
      return [...p.filter((x) => !ids.has(x.id)), ...add];
    });
    setUnits((u) => ({ ...u, [t.id]: "h" }));
    pushLog("підставив розподіл з годин трекерів", t.name + " · " + periodLabel(period) + ", " + chosen.length + " " + plural(chosen.length, "людина", "людини", "людей"));
    setToast("Підставили з годин: " + chosen.length + " " + plural(chosen.length, "людина", "людини", "людей") + ". Перевірте й подайте період.");
    setSugg((m) => { const n = { ...m }; delete n[t.id]; return n; });
  }
  function submitPeriod(t) {
    if (!canEditTeam(t)) return denied("подавати період команди «" + t.name + "»");
    const bad = teamMembers(t.id).filter((e) => !partRO(e.id) && rowTotal(e.id) !== 100);
    if (bad.length) return setToast("Не подамо: у " + bad.length + " " + plural(bad.length, "людини", "людей", "людей") + " сума не 100%.");
    editTeam(t.id, (x) => ({ ...x, submitted: { ...(x.submitted || {}), [pKey]: { by: user.name, at: nowISO() } } }));
    pushLog("подав період", t.name + " · " + periodLabel(period));
    setToast("Період подано: " + t.name + ", " + periodLabel(period));
  }
  function reopenPeriod(t) {
    if (!isAdmin) return denied("відкрити поданий період може лише адміністратор");
    editTeam(t.id, (x) => { const sub = { ...(x.submitted || {}) }; delete sub[pKey]; return { ...x, submitted: sub }; });
    pushLog("відкрив поданий період", t.name + " · " + periodLabel(period));
  }
  const canEditTeam = (t) => isAdmin || (t.owner || "").toLowerCase() === (user ? user.name.toLowerCase() : "—");
  const setEmp = (id, patch) => setEmployees((p) => p.map((e) => (e.id === id ? { ...e, ...patch, updatedAt: nowISO() } : e)));
  function joinTeam(empId, teamId) {
    const e = employees.find((x) => x.id === empId), t = teams.find((x) => x.id === teamId);
    // Звільнену людину при виході з команди не «стираємо»: команда лишається в історії, щоб минулі періоди її бачили.
    let teamHist = ((e && e.teamHist) || []).filter((h) => h.teamId !== teamId);
    if (e && e.leftOn && e.teamId && e.teamId !== teamId) teamHist = [...teamHist.filter((h) => h.teamId !== e.teamId), { teamId: e.teamId, until: e.leftOn }];
    setEmp(empId, { teamId, teamAlloc: [], teamHist });
    pushLog(teamId ? "додав до команди" : "прибрав з команди", (e ? e.name : empId) + (t ? " → " + t.name : ""));
  }

  const stampTeam = (t) => ({ ...t, updatedAt: nowISO(), updatedBy: user ? user.name : "" });
  const editTeam = (id, fn) => setTeams((p) => p.map((t) => (t.id === id ? stampTeam(fn(t)) : t)));
  function setTeamOwner(id, owner) {
    if (!isAdmin) return denied("призначати відповідального може лише адміністратор");
    editTeam(id, (t) => ({ ...t, owner }));
    pushLog("призначив відповідального за %", (teams.find((t) => t.id === id) || {}).name + " → " + owner);
  }
  function addTeam() {
    const n = newTeam.trim();
    if (!n) return setListNote("Впишіть назву команди.");
    if (teams.some((t) => t.name.toLowerCase() === n.toLowerCase())) return setListNote("Така команда вже є.");
    setTeams((p) => [...p, stampTeam({ id: uid("tm"), name: n, alloc: [] })]);
    setNewTeam(""); pushLog("додав команду", n);
  }
  function removeTeam(id) {
    if (!isAdmin) return denied("прибирати команди може лише адміністратор");
    const t = teams.find((x) => x.id === id);
    setTeams((p) => p.filter((x) => x.id !== id)); tomb("tm:" + id);
    pushLog("прибрав команду", t ? t.name : id);
  }
  function suggestCodes() {
    let n = 0;
    const next = { ...codes };
    allProjects.forEach((p) => { if (!next[p]) { const g = guessCode(p); if (g) { next[p] = g; n++; } } });
    setCodes(next);
    setListNote(n ? "Підставили коди для " + n + " проєктів — перевірте й виправте, де не вгадали." : "Нових збігів не знайшли, впишіть коди вручну.");
    if (n) pushLog("підставив коди проєктів", String(n));
  }
  async function copyTag(text) {
    try { await navigator.clipboard.writeText(text); setToast("Тег скопійовано: " + text); }
    catch (e) { setToast("Не вдалося скопіювати — виділіть тег і скопіюйте вручну."); }
  }
  const noCode = allProjects.filter((p) => !codes[p]);

  function decide(t, project, ok) {
    const a = (t.approvals || []).find((x) => x.project === project);
    if (!a) return;
    if (!canDecide(a)) return denied("погоджувати може PM проєкту «" + project + "» або адміністратор");
    const comment = (approveNote[t.id + ":" + project] || "").trim();
    if (!ok && !comment) { setToast("Для заперечення напишіть причину."); return; }
    setTransfers((p) => p.map((x) => (x.id !== t.id ? x : {
      ...x, updatedAt: nowISO(),
      approvals: (x.approvals || []).map((y) => (y.project !== project ? y : {
        ...y, status: ok ? "approved" : "rejected", by: user.name, at: nowISO(), comment,
      })),
    })));
    setApproveNote((n) => ({ ...n, [t.id + ":" + project]: "" }));
    pushLog(ok ? "погодив переведення" : "заперечив проти переведення",
      nameOf(t) + ", " + project + (comment ? " — " + comment : ""));
    setToast(ok ? "Погоджено: " + nameOf(t) + ", " + project : "Заперечення записано");
  }
  const myPending = transfers.filter((t) => !t.cancelled && (t.approvals || []).some((a) => a.status === "pending" && canDecide(a)));
  const awaiting = transfers.filter((t) => !t.cancelled && approvalState(t, settings.approvalMode) === "pending");
  const objected = transfers.filter((t) => !t.cancelled && approvalState(t, settings.approvalMode) === "rejected");

  const journal = transfers.filter((t) => {
    if (statusFilter !== "all" && statusFilter !== statusOf(t, today)) return false;
    const q = journalQuery.trim().toLowerCase();
    return !q || [nameOf(t), allocText(t.from), allocText(t.to), t.reason, t.note, t.partner].join(" ").toLowerCase().includes(q);
  });

  function downloadXlsx(name, sheets) {
    const wb = XLSX.utils.book_new();
    sheets.forEach((sh) => {
      const ws = XLSX.utils.aoa_to_sheet(sh.rows);
      if (sh.cols) ws["!cols"] = sh.cols.map((w) => ({ wch: w }));
      if (sh.freeze) ws["!views"] = [{ state: "frozen", ySplit: sh.freeze }];
      XLSX.utils.book_append_sheet(wb, ws, sh.name);
    });
    XLSX.writeFile(wb, name);
  }
  const exportJournal = () => downloadXlsx("perevedennya-" + today + ".xlsx", [{
    name: "Журнал", freeze: 1, cols: [24, 26, 30, 30, 14, 14, 14, 26, 24, 20, 16],
    rows: [
      ["Співробітник", "Посада", "Було", "Стало", "Дата переведення", "Повернення", "Статус", "Підстава", "Коментар", "People Partner", "Створено"],
      ...journal.map((t) => [nameOf(t), employees.find((e) => e.id === t.employeeId)?.position || "", allocText(t.from), allocText(t.to), fmt(t.effectiveDate),
        t.temporary ? fmt(t.returnDate) : "постійне", STATUS[statusOf(t, today)].label, t.reason, t.note, t.partner, fmtDT(t.createdAt)]),
    ],
  }]);

  /* ─── зріз на дату ──────────────────────────────────────────────────── */
  const snapshot = useMemo(() => {
    const byProject = {};
    employees.forEach((e) => {
      allocAt(e, transfers, snapDate).forEach((x) => {
        (byProject[x.project] = byProject[x.project] || []).push({ name: e.name, id: e.id, percent: x.percent });
      });
    });
    Object.values(byProject).forEach((l) => l.sort((a, b) => b.percent - a.percent || a.name.localeCompare(b.name, "uk")));
    const split = employees.filter((e) => allocAt(e, transfers, snapDate).length > 1).length;
    const between = transfers.filter((t) => !t.cancelled && ((t.effectiveDate > today && t.effectiveDate <= snapDate) || (t.effectiveDate <= today && t.effectiveDate > snapDate))).length;
    // Порівняння з іншою датою: хто прийшов / пішов / змінив відсоток у кожному проєкті.
    const diff = {};
    if (snapCmp) {
      const before = {};
      employees.forEach((e) => allocAt(e, transfers, snapCmp).forEach((x) => { (before[x.project] = before[x.project] || {})[e.id] = x.percent; }));
      const projects = new Set([...Object.keys(byProject), ...Object.keys(before)]);
      projects.forEach((p) => {
        const now = Object.fromEntries((byProject[p] || []).map((x) => [x.id, x.percent])), was = before[p] || {};
        const nameById = Object.fromEntries(employees.map((e) => [e.id, e.name]));
        const rows = [];
        Object.keys(now).forEach((id) => { if (was[id] === undefined) rows.push({ id, name: nameById[id], kind: "in", from: 0, to: now[id] }); else if (Math.abs(was[id] - now[id]) > 0.001) rows.push({ id, name: nameById[id], kind: "chg", from: was[id], to: now[id] }); });
        Object.keys(was).forEach((id) => { if (now[id] === undefined) rows.push({ id, name: nameById[id], kind: "out", from: was[id], to: 0 }); });
        const f = (o) => Object.values(o).reduce((a, v) => a + v / 100, 0);
        diff[p] = { rows, dFte: f(now) - f(was) };
      });
    }
    const all = Object.keys(byProject);
    const names = (snapCmp ? [...new Set([...all, ...Object.keys(diff)])] : all).sort((a, b) => a.localeCompare(b, "uk"));
    return { byProject, split, between, diff, names };
  }, [employees, transfers, snapDate, snapCmp, today]);
  const fteIn = (list) => list.reduce((s, x) => s + x.percent / 100, 0);
  const exportSnapshot = () => downloadXlsx("zriz-" + snapDate + ".xlsx", [
    { name: "Зріз " + fmt(snapDate), freeze: 1, cols: [26, 26, 12],
      rows: [["Проєкт", "Співробітник", "Відсоток"],
        ...snapshot.names.flatMap((p) => snapshot.byProject[p].map((x) => [p, x.name, x.percent]))] },
    { name: "Підсумок", freeze: 1, cols: [26, 12, 12],
      rows: [["Проєкт", "Людей", "Ставок"],
        ...snapshot.names.map((p) => [p, snapshot.byProject[p].length, Number(fteIn(snapshot.byProject[p]).toFixed(2))])] },
  ]);

  /* ─── звіт ──────────────────────────────────────────────────────────── */
  const years = useMemo(() => {
    const s = new Set(transfers.map((t) => t.effectiveDate.slice(0, 4)));
    s.add(today.slice(0, 4));
    return Array.from(s).sort().reverse();
  }, [transfers, today]);

  const report = useMemo(() => {
    const live = transfers.filter((t) => !t.cancelled && t.effectiveDate.slice(0, 4) === year);
    // «Білоус Богдан» і «Богдан Білоус» — одна людина: зводимо за набором слів, показуємо найчастіше написання.
    const ppKey = (n) => String(n || "").toLowerCase().split(/\s+/).filter(Boolean).sort().join(" ");
    const ppVariants = new Map();
    transfers.forEach((t) => { if (!t.partner) return; const k = ppKey(t.partner), m = ppVariants.get(k) || new Map(); m.set(t.partner, (m.get(t.partner) || 0) + 1); ppVariants.set(k, m); });
    const ppName = (n) => { if (!n) return "не вказано"; const m = ppVariants.get(ppKey(n)); return m ? [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "uk"))[0][0] : n; };
    const months = MONTHS.map((_, i) => {
      const key = year + "-" + pad(i + 1);
      const items = live.filter((t) => monthKey(t.effectiveDate) === key).sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
      const byPP = {}; let splits = 0;
      items.forEach((t) => { const k = ppName(t.partner); byPP[k] = (byPP[k] || 0) + 1; if (asAlloc(t.to).length > 1) splits++; });
      return { key, label: MONTHS[i], items, byPP, splits, count: items.length };
    });
    const moves = {}, heads = {}, ppTotals = {}, reasons = {};
    allProjects.forEach((p) => (moves[p] = { in: 0, out: 0 }));
    live.forEach((t) => {
      const f = allocMap(t.from), to = allocMap(t.to);
      new Set([...Object.keys(f), ...Object.keys(to)]).forEach((p) => {
        const d = (to[p] || 0) - (f[p] || 0);
        moves[p] = moves[p] || { in: 0, out: 0 };
        if (d > 0) moves[p].in += d / 100; else if (d < 0) moves[p].out += -d / 100;
      });
      const k = ppName(t.partner); ppTotals[k] = (ppTotals[k] || 0) + 1;
      const r = t.reason || "не вказано"; reasons[r] = (reasons[r] || 0) + 1;
    });
    employees.forEach((e) => allocAt(e, transfers, today).forEach((x) => {
      heads[x.project] = heads[x.project] || { people: 0, fte: 0 };
      heads[x.project].people++; heads[x.project].fte += x.percent / 100;
    }));
    return { months, max: Math.max(1, ...months.map((m) => m.count)), total: live.length, moves, heads, ppTotals, reasons };
  }, [transfers, year, allProjects, employees, today]);

  const exportTags = () => downloadXlsx("tegy-" + pKey + ".xlsx", [
    { name: "Табель " + pKey, freeze: 1, cols: [26, 24, 24, 34, 40, 12, 40, 12],
      rows: [["Співробітник", "Посада", "Команда", "Розподіл", "Тег", "Разом, %", "Години", "Годин разом"],
        ...teams.flatMap((t) => teamMembers(t.id).map((e) => {
          const a = allocIn(e.id, pKey), h = hoursIn(e.id);
          return [e.name, e.position || "", t.name, a.length ? allocText(a) : "", tagOf(a, codes), rowTotal(e.id), hoursText(h), h.length ? hoursTotal(h) : ""];
        }))] },
    { name: "Історія", freeze: 1, cols: [22, 26, 24, 40, 12, 10, 22],
      rows: [["Період", "Співробітник", "Команда", "Тег", "Разом, %", "Годин", "Оновив"],
        ...entries.slice().sort((a, b) => b.periodKey.localeCompare(a.periodKey)).map((x) => {
          const e = employees.find((y) => y.id === x.employeeId) || {};
          const t = teams.find((y) => y.id === lastTeamId(e)) || {};
          return [x.periodKey, e.name || x.employeeId, t.name || "", tagOf(x.alloc, codes),
            (x.alloc || []).reduce((a2, r) => a2 + (Number(r.percent) || 0), 0), hasHours(x) ? hoursTotal(x.hours) : "", x.updatedBy || ""];
        })] },
    { name: "Команди", freeze: 1, cols: [28, 24, 16, 10, 24],
      rows: [["Команда", "Відповідальний", "Заповнено", "Людей", "Період подано"],
        ...teams.map((t) => { const sb = (t.submitted || {})[pKey];
          return [t.name, t.owner || "", filledIn(t.id), teamMembers(t.id).length, sb ? sb.by + ", " + fmtDT(sb.at) : "ні"]; })] },
    { name: "Коди", freeze: 1, cols: [30, 16],
      rows: [["Проєкт", "Код"], ...allProjects.map((p) => [p, codes[p] || ""])] },
  ]);

  /* ─── місяць для фін. обліку ────────────────────────────────────────── */
  const finKey = monthKeyOf(finMonth.y, finMonth.m);
  const finDays = lastDay(finMonth.y, finMonth.m);
  const finK1 = periodKey(finMonth.y, finMonth.m, 1), finK2 = periodKey(finMonth.y, finMonth.m, 2);
  const finClose = fin.find((x) => x.id === "fc_" + finKey);
  const finClosed = !!(finClose && finClose.closed);
  const teamNameOf = (id) => (teams.find((t) => t.id === id) || {}).name || "";
  const byTeamName = (a, b) => (a.team || "яяя").localeCompare(b.team || "яяя", "uk") || a.name.localeCompare(b.name, "uk");

  const finData = useMemo(() => {
    const filled = (id, k) => allocIn(id, k).some((r) => r.percent > 0);
    const mStart = finK1.slice(0, 7) + "-01", mMid = finK1.slice(0, 7) + "-15", mMid2 = finK1.slice(0, 7) + "-16", mEnd = lastDayISO(finMonth.y, finMonth.m);
    const inTeam = (e) => !!(lastTeamId(e) && teams.some((t) => t.id === lastTeamId(e)));
    const working = (e) => workingOn(e, mStart) && (!e.hiredOn || e.hiredOn <= mEnd);
    // Завантажений звіт годин має перевагу над табелем, але поступається ручному коригуванню.
    const repRec = fin.find((x) => x.id === "fr_" + finKey);
    const repRows = new Map((((repRec && repRec.rows) || [])).map((r) => [r.e, asAlloc((r.a || []).map(([project, percent]) => ({ project, percent })))]));
    // У фін. облік потрапляють усі, хто є в табелі чи у звіті, і ті, у кого в місяці були зміни за переведеннями.
    const people = employees.filter((e) => working(e) || filled(e.id, finK1) || filled(e.id, finK2) || repRows.has(e.id));
    const trBy = new Map();
    transfers.forEach((t) => { if (!trBy.has(t.employeeId)) trBy.set(t.employeeId, []); trBy.get(t.employeeId).push(t); });
    const rows = people.map((e) => {
      const tr = trBy.get(e.id) || [];
      const sheet = inTeam(e) || filled(e.id, finK1) || filled(e.id, finK2);
      const moves = movesIn(e, tr, mStart, mEnd);
      const b1 = blendAlloc(e, tr, mStart, mMid), b2 = blendAlloc(e, tr, mMid2, mEnd);
      const byMoves = blendAlloc(e, tr, mStart, mEnd);
      const L1 = loanAdj(e.id, finK1, sheet ? asAlloc(allocIn(e.id, finK1)).filter((r) => r.percent > 0) : b1);
      const L2 = loanAdj(e.id, finK2, sheet ? asAlloc(allocIn(e.id, finK2)).filter((r) => r.percent > 0) : b2);
      const a1 = L1.alloc, a2 = L2.alloc, loaned = L1.applied || L2.applied;
      const loan = [L1.applied && "01–15: " + L1.text, L2.applied && "16–" + finDays + ": " + L2.text].filter(Boolean).join("; ");
      const fromRep = repRows.get(e.id) || null;
      const calc = fromRep || (sheet || loaned ? mergeHalves(a1, a2, finDays) : byMoves);
      const ov = fin.find((x) => x.id === "fo_" + finKey + "_" + e.id);
      const manual = !!(ov && ov.alloc);
      const alloc = manual ? asAlloc(ov.alloc).filter((r) => r.percent > 0) : calc;
      return {
        id: e.id, name: e.name, position: e.position || "", teamId: lastTeamId(e), team: teamNameOf(lastTeamId(e)),
        t1: tagOf(a1, codes), t2: tagOf(a2, codes), calc, calcTag: tagOf(calc, codes),
        alloc, tag: tagOf(alloc, codes), total: num2(alloc.reduce((s, r) => s + r.percent, 0)),
        manual, note: (ov && ov.note) || "", by: manual ? ov.updatedBy || "" : "", at: manual ? ov.updatedAt || "" : "",
        miss: [fromRep ? "зі звіту годин" : !sheet ? (moves.length ? "без табеля · за переведеннями" : "без табеля · за довідником")
          : !a1.length && !a2.length ? "немає даних" : !a1.length ? "бракує 01–15" : !a2.length ? "бракує 16–" + finDays : "",
          loan && !fromRep ? "позичання " + loan : ""].filter(Boolean).join(" · "),
        loan: fromRep ? "" : loan,
        source: fromRep ? "звіт" : sheet ? "табель" : moves.length ? "переведення" : "довідник",
        // У табелі інші цифри, ніж дають переведення цього місяця, — підкажемо, який тег очікується.
        expect: sheet && !loaned && moves.length && allocSig(calc) !== allocSig(byMoves) ? tagOf(byMoves, codes) : "",
        moves: moves.map((t) => t.effectiveDate > mStart && t.effectiveDate <= mEnd ? t.effectiveDate : t.returnDate),
      };
    }).filter((r) => r.source === "табель" || r.source === "звіт" || r.moves.length || r.loan).sort(byTeamName);
    const pending = teams.filter((t) => employees.some((e) => inTeamOn(e, t.id, finK1.slice(0, 7) + "-01")))
      .map((t) => ({ name: t.name, h1: !!(t.submitted || {})[finK1], h2: !!(t.submitted || {})[finK2] }));
    return { rows, pending };
  }, [employees, entries, teams, fin, codes, finKey, transfers, loanIdx]);

  // Закритий місяць показуємо зі збереженого знімка: цифри й теги не рухаються.
  const finRows = useMemo(() => {
    if (!finClosed) return finData.rows;
    const live = new Map(finData.rows.map((r) => [r.id, r]));
    return (finClose.rows || []).filter((s) => live.has(s.e)).map((s) => {
      const l = live.get(s.e), e = employees.find((x) => x.id === s.e);
      const alloc = (s.a || []).map(([project, percent]) => ({ project, percent: Number(percent) || 0 }));
      const teamId = lastTeamId(e);
      return {
        t1: "", t2: "", calc: [], calcTag: "", miss: "", ...(l || {}),
        id: s.e, name: (e && e.name) || s.name || s.e, position: (e && e.position) || "", teamId, team: teamNameOf(teamId),
        alloc, tag: s.t || tagOf(alloc, codes), total: num2(alloc.reduce((x, r) => x + r.percent, 0)),
        manual: !!s.m, by: s.b || "", at: "", note: s.n || "",
        drift: !!l && allocSig(s.m ? alloc : l.calc) !== allocSig(alloc),
      };
    }).sort(byTeamName);
  }, [finClosed, finClose, finData, employees, teams, codes]);
  const finQ = finQuery.trim().toLocaleLowerCase("uk");
  const finShown = finRows.filter((r) => (finTeam === "all" || r.teamId === finTeam) &&
    (!finQ || String(r.name || "").toLocaleLowerCase("uk").includes(finQ)));
  const finCols = (() => {
    const used = new Set();
    finShown.forEach((r) => [...r.alloc, ...(r.calc || [])].forEach((a) => a.percent > 0 && used.add(a.project)));
    return uniq([...orderedProjects.filter((p) => used.has(p)), ...used]);
  })();
  // Навантаження на команди: сума часток людей команди по проєктах, у ставках (FTE).
  const finLoad = (() => {
    const used = new Set(), byTeam = new Map();
    finRows.forEach((r) => {
      if (!r.alloc.length) return;
      const k = r.teamId || "";
      if (!byTeam.has(k)) byTeam.set(k, { id: k, name: r.team || "Без команди", people: 0, fte: 0, proj: {} });
      const t = byTeam.get(k);
      t.people++;
      r.alloc.forEach((a) => { if (a.percent > 0) { used.add(a.project); t.proj[a.project] = (t.proj[a.project] || 0) + a.percent / 100; t.fte += a.percent / 100; } });
    });
    const cols = uniq([...orderedProjects.filter((p) => used.has(p)), ...used]);
    const list = [...byTeam.values()].sort((a, b) => (a.id ? 0 : 1) - (b.id ? 0 : 1) || a.name.localeCompare(b.name, "uk"));
    const total = { people: list.reduce((x, t) => x + t.people, 0), fte: list.reduce((x, t) => x + t.fte, 0),
      proj: Object.fromEntries(cols.map((c) => [c, list.reduce((x, t) => x + (t.proj[c] || 0), 0)])) };
    return { cols, list, total };
  })();
  const finBad = finData.rows.filter((r) => r.alloc.length && Math.abs(r.total - 100) > 0.01);
  const finOpen = finData.pending.filter((t) => !t.h1 || !t.h2);
  const finDrift = finRows.filter((r) => r.drift).length;

  /* ─── теги за проміжок ──────────────────────────────────────────────────
     Замість зведеного місяця теги можна взяти за будь-який відрізок дат.
     Кожен день важить однаково. Повний місяць усередині відрізка береться так,
     як його показує фін. облік (закритий знімок → коригування → розрахунок).
     Частина місяця — по днях: звіт годин (він місячний) → половина табеля,
     куди потрапляє день (порожня — береться інша) → переведення. */
  const tagSpan = (() => {
    const mS = monthKeyOf(finMonth.y, finMonth.m) + "-01", mE = lastDayISO(finMonth.y, finMonth.m);
    if (tagRange.mode === "h1") return { from: mS, to: finKey + "-15" };
    if (tagRange.mode === "h2") return { from: finKey + "-16", to: mE };
    if (tagRange.mode === "custom") return { from: tagRange.from || mS, to: tagRange.to || mE };
    return { from: mS, to: mE };
  })();
  const tagOn = tagRange.mode !== "month";
  const tagSpanBad = tagOn && (!/^\d{4}-\d{2}-\d{2}$/.test(tagSpan.from) || !/^\d{4}-\d{2}-\d{2}$/.test(tagSpan.to) ||
    tagSpan.from > tagSpan.to || daysBetween(tagSpan.from, tagSpan.to) > 366);
  const tagSpanLabel = tagRange.mode === "h1" ? "01–15 " + finLabel(finMonth).toLowerCase()
    : tagRange.mode === "h2" ? "16–" + finDays + " " + finLabel(finMonth).toLowerCase()
    : fmt(tagSpan.from) + "–" + fmt(tagSpan.to);

  /* Розподіл людини за довільний відрізок дат (спільний для тегів за період і відомостей ЗП).
     kind: "облік" — дані табеля, звіту годин, коригування чи закритого місяця;
           "довідник" — лише розподіл за довідником і переведеннями; "змішано"; "немає". */
  function spanCalculator(from, to) {
    const inTeam = (e) => !!(lastTeamId(e) && teams.some((t) => t.id === lastTeamId(e)));
    const live = (list) => asAlloc(list).filter((r) => r.percent > 0);
    const repOf = (mk, id) => {
      const rec = fin.find((x) => x.id === "fr_" + mk);
      const row = ((rec && rec.rows) || []).find((r) => r.e === id);
      return row ? live((row.a || []).map(([project, percent]) => ({ project, percent }))) : null;
    };
    // Відрізок ріжемо на шматки по місяцях.
    const segs = [];
    for (let d = from; d <= to;) {
      const y = +d.slice(0, 4), m = +d.slice(5, 7), end = lastDayISO(y, m);
      const segTo = end < to ? end : to;
      segs.push({ y, m, mk: monthKeyOf(y, m), from: d, to: segTo, full: d.endsWith("-01") && segTo === end });
      d = plusDays(segTo, 1);
    }
    const trBy = new Map();
    transfers.forEach((t) => { if (!trBy.has(t.employeeId)) trBy.set(t.employeeId, []); trBy.get(t.employeeId).push(t); });
    return (e) => {
      const tr = trBy.get(e.id) || [];
      const raw = new Map(), notes = new Set();
      let days = 0, fromData = false, fromDir = false;
      const add = (alloc, w, isData) => {
        alloc.forEach((r) => raw.set(r.project, (raw.get(r.project) || 0) + r.percent * w)); days += w;
        if (isData) fromData = true; else fromDir = true;
      };
      segs.forEach((s) => {
        const list = dayList(s.from, s.to).filter((d) => (!e.hiredOn || d >= e.hiredOn) && (!e.leftOn || d <= e.leftOn));
        if (!list.length) return;
        const k1 = periodKey(s.y, s.m, 1), k2 = periodKey(s.y, s.m, 2);
        const r1 = live(allocIn(e.id, k1)), r2 = live(allocIn(e.id, k2));
        const sheet = inTeam(e) || r1.length > 0 || r2.length > 0;
        // Підтверджені позичання змінюють розподіл половини місяця.
        const L1 = loanAdj(e.id, k1, r1), L2 = loanAdj(e.id, k2, r2);
        const a1 = L1.alloc, a2 = L2.alloc;
        const hasLoan = loanIdx.has(e.id + "|" + k1) || loanIdx.has(e.id + "|" + k2);
        const sheetLoanNote = (which) => { const t = which.filter((L) => L.applied).map((L) => L.text).join(", "); if (t) notes.add("позичання за " + finLabel(s).toLowerCase() + ": " + t); };
        // Для людей без табеля: розподіл за довідником + підтверджені позичання (це вже дані обліку).
        let loanUsed = false;
        const dirHalf = (d, alloc) => {
          if (!hasLoan) return alloc;
          const L = loanAdj(e.id, +d.slice(8, 10) <= 15 ? k1 : k2, alloc);
          if (L.applied) { loanUsed = true; notes.add("позичання за " + finLabel(s).toLowerCase() + ": " + L.text); }
          return L.alloc;
        };
        const rep = repOf(s.mk, e.id);
        if (s.full) {
          // Повний місяць — рівно те, що показує фін. облік за цей місяць.
          const close = fin.find((x) => x.id === "fc_" + s.mk);
          const snap = close && close.closed && (close.rows || []).find((x) => x.e === e.id);
          const ov = fin.find((x) => x.id === "fo_" + s.mk + "_" + e.id);
          const alloc = snap ? live((snap.a || []).map(([project, percent]) => ({ project, percent })))
            : ov && ov.alloc ? live(ov.alloc)
            : rep || (sheet ? mergeHalves(a1, a2, lastDay(s.y, s.m))
              : hasLoan ? mergeHalves(dirHalf(s.mk + "-01", blendAlloc(e, tr, s.mk + "-01", s.mk + "-15")), dirHalf(s.mk + "-16", blendAlloc(e, tr, s.mk + "-16", s.to)), lastDay(s.y, s.m))
              : blendAlloc(e, tr, s.from, s.to));
          const isData = !!(snap || (ov && ov.alloc) || rep || sheet || loanUsed);
          if (!snap && !(ov && ov.alloc) && !rep && sheet) sheetLoanNote([L1, L2]);
          if (alloc.length) add(alloc, list.length, isData); else notes.add("немає даних за " + finLabel(s).toLowerCase());
          if (snap) notes.add(finLabel(s).toLowerCase() + " — із закритого місяця");
          else if (ov && ov.alloc) notes.add(finLabel(s).toLowerCase() + " — з коригуванням");
          return;
        }
        if (rep) { add(rep, list.length, true); notes.add("звіт годин за " + finLabel(s).toLowerCase() + " місячний — узято його"); return; }
        list.forEach((d) => {
          if (!sheet) { loanUsed = false; const a = dirHalf(d, live(allocAt(e, tr, d))); return add(a, 1, loanUsed); }
          const half = +d.slice(8, 10) <= 15 ? 1 : 2;
          const own = half === 1 ? a1 : a2, other = half === 1 ? a2 : a1;
          if (own.length) { sheetLoanNote([half === 1 ? L1 : L2]); return add(own, 1, true); }
          if (other.length) { notes.add((half === 1 ? "01–15" : "16–" + lastDay(s.y, s.m)) + " не заповнено — взято іншу половину"); return add(other, 1, true); }
          notes.add("немає даних за частину днів");
        });
      });
      const alloc = days ? roundAlloc(new Map([...raw].map(([p, v]) => [p, v / days]))) : [];
      const kind = !alloc.length ? "немає" : fromData && fromDir ? "змішано" : fromData ? "облік" : "довідник";
      // Чи діє в цьому відрізку переведення (воно має переважати фіксований розподіл з файлу).
      const transfer = tr.some((t) => !t.cancelled && t.effectiveDate && t.effectiveDate <= to
        && !(t.temporary && t.returnDate && t.returnDate <= from));
      return { alloc, notes: [...notes], kind, transfer };
    };
  }

  const tagByRange = useMemo(() => {
    const out = new Map();
    if (!tagOn || tagSpanBad) return out;
    const calc = spanCalculator(tagSpan.from, tagSpan.to);
    finRows.forEach((row) => {
      const e = employees.find((x) => x.id === row.id);
      if (!e) return;
      const x = calc(e);
      out.set(row.id, { alloc: x.alloc, tag: tagOf(x.alloc, codes), note: x.notes.join("; ") });
    });
    return out;
  }, [tagOn, tagSpanBad, tagSpan.from, tagSpan.to, finRows, employees, entries, teams, fin, transfers, codes, loanIdx]);
  // Для відомостей ЗП: той самий розрахунок за проміжок і перетворення на коди.
  const paySpanCalc = useCallback((from, to) => spanCalculator(from, to), [teams, fin, entries, transfers, loanIdx]);
  const payParts = useCallback((alloc) => tagParts(alloc, codes), [codes]);
  const payOvertime = useCallback((empId, from, to) => overtimeFor(entries, empId, from, to), [entries]);
  // Рядок для вивантаження: за місяць — як є, за проміжок — із перерахованим розподілом.
  const tagRow = (r) => {
    if (!tagOn) return r;
    const x = tagByRange.get(r.id) || { alloc: [], tag: "" };
    return { ...r, alloc: x.alloc, tag: x.tag };
  };

  function setFinRecord(empId, patch) {
    if (!isAdmin) return denied("коригувати місяць для фін. обліку може лише адміністратор");
    if (finClosed) return setToast("Місяць закрито — спершу відкрийте його.");
    const id = "fo_" + finKey + "_" + empId;
    setFin((p) => {
      const old = p.find((x) => x.id === id) || { id, kind: "override", monthKey: finKey, employeeId: empId, alloc: null, note: "" };
      const next = { ...old, ...patch, updatedAt: nowISO(), updatedBy: user.name };
      return p.some((x) => x.id === id) ? p.map((x) => (x.id === id ? next : x)) : [...p, next];
    });
  }
  function setFinCell(row, project, value) {
    const n = value === "" ? 0 : Number(value);
    if (!Number.isFinite(n)) return;
    const v = Math.max(0, Math.min(100, n));
    const rows = row.alloc.map((r) => (r.project === project ? { ...r, percent: v } : r)).filter((r) => r.percent > 0);
    if (v > 0 && !rows.some((r) => r.project === project)) rows.push({ project, percent: v });
    // Повернули цифри до розрахунку — коригування знімається само.
    setFinRecord(row.id, { alloc: allocSig(rows) === allocSig(row.calc) ? null : rows });
  }
  function resetFin(row) {
    setFinRecord(row.id, { alloc: null });
    pushLog("скинув коригування місяця", row.name + " · " + finLabel(finMonth));
  }
  function closeMonth() {
    if (!isAdmin) return denied("закрити місяць може лише адміністратор");
    if (finBad.length) {
      return setToast("Не закриємо: сума не 100% у " + finBad.length + " " + plural(finBad.length, "людини", "людей", "людей") + " (" +
        finBad.slice(0, 3).map((r) => r.name).join(", ") + (finBad.length > 3 ? "…" : "") + ").");
    }
    const rows = finData.rows.filter((r) => r.alloc.length);
    if (!rows.length) return setToast("За " + finLabel(finMonth) + " ще немає жодних даних.");
    const empty = finData.rows.length - rows.length;
    // Місяць, що ще не скінчився, чи неподані періоди — закриття лише як свідоме виняткове рішення з причиною.
    const notEnded = todayISO() <= lastDayISO(finMonth.y, finMonth.m);
    const gaps = [
      notEnded && "місяць ще не закінчився (до " + fmt(lastDayISO(finMonth.y, finMonth.m)) + ")",
      finOpen.length && "не всі періоди подано: " + finOpen.map((t) => t.name + " (" + [!t.h1 && "01–15", !t.h2 && "16–" + finDays].filter(Boolean).join(", ") + ")").join("; "),
    ].filter(Boolean);
    let force = "";
    if (gaps.length) {
      const why = window.prompt("Закрити " + finLabel(finMonth) + " зараз не можна без виняткового рішення:\n• " + gaps.join("\n• ") +
        "\n\nТеги за відсутні половини візьмуться з іншої половини або за довідником.\nЩоб усе одно закрити, вкажіть причину (запишеться в журнал):");
      force = (why || "").trim();
      if (!force) return setToast("Місяць не закрито: без причини винятку закривати неповні дані не можна.");
    }
    const msg = "Закрити " + finLabel(finMonth) + " для фін. обліку? Цифри й теги зафіксуються для " + rows.length + " " + plural(rows.length, "людини", "людей", "людей") + "." +
      (empty ? "\n\nБез даних " + empty + " — у звіт не потраплять." : "");
    if (!window.confirm(msg)) return;
    const stamp = nowISO();
    const snapRows = rows.map((r) => ({
      e: r.id, name: r.name, a: r.alloc.map((x) => [x.project, x.percent]), t: r.tag,
      ...(r.manual ? { m: 1, b: r.by } : {}), ...(r.note ? { n: r.note } : {}),
    }));
    const rec = { id: "fc_" + finKey, kind: "close", monthKey: finKey, closed: true, by: user.name, at: stamp, rows: snapRows, updatedAt: stamp, updatedBy: user.name, ...(force ? { force, gaps } : {}) };
    setFin((p) => [...p.filter((x) => x.id !== rec.id), rec]);
    pushLog("закрив місяць для фін. обліку", finLabel(finMonth) + ", " + rows.length + " " + plural(rows.length, "людина", "людини", "людей") + (force ? " · виняток: " + force : ""));
    setToast("Місяць закрито: " + finLabel(finMonth));
  }
  function reopenMonth() {
    if (!isAdmin) return denied("відкрити місяць може лише адміністратор");
    if (!window.confirm("Відкрити " + finLabel(finMonth) + " знову? Цифри знову рахуватимуться з табеля (ручні коригування збережуться).")) return;
    const stamp = nowISO();
    setFin((p) => p.map((x) => (x.id === "fc_" + finKey ? { ...x, closed: false, rows: [], reopenedBy: user.name, reopenedAt: stamp, updatedAt: stamp, updatedBy: user.name } : x)));
    pushLog("відкрив місяць для фін. обліку", finLabel(finMonth));
  }
  /* Теги для таблиці зарплат: рядок на людину, відсотки по кодах і тег {prd:…}. */
  const finPicked = finShown.filter((r) => finPick[r.id]);
  /* Звіт годин: один файл на місяць (проєкт, людина, години). Назви, які довелось
     зіставляти руками, запам'ятовуються, тож наступного місяця питати не доведеться. */
  const repAlias = settings.reportProjects || {};
  const repPeople = settings.reportPeople || {};
  const repRec = fin.find((x) => x.id === "fr_" + finKey);
  const repCount = ((repRec && repRec.rows) || []).length;

  async function readReport(file) {
    setRepFile(null); setRepPick({ p: {}, e: {} });
    try {
      const isCsv = /\.csv$/i.test(file.name);
      const wb = isCsv ? XLSX.read(await file.text(), { type: "string" }) : XLSX.read(await file.arrayBuffer(), { type: "array" });
      let rows = [];
      for (const n of wb.SheetNames) {
        const r = XLSX.utils.sheet_to_json(wb.Sheets[n], { defval: "" });
        if (r.length && Object.keys(r[0]).length >= 3) { rows = r; break; }
      }
      const keys = Object.keys(rows[0] || {});
      const find = (...words) => keys.find((k) => words.some((w) => k.toLowerCase().includes(w)));
      const kProj = find("project", "проєкт", "проект");
      const kName = find("employee", "user", "співроб", "людина");
      const kTime = keys.find((k) => /spent/i.test(k) && !/total/i.test(k)) || find("годин", "hours");
      const kPct = find("percent", "відсот");
      if (!kProj || !kName || (!kTime && !kPct)) {
        return setToast("У файлі не видно потрібних стовпчиків: проєкт, співробітник і години (spent_time) або відсоток.");
      }
      const byName = new Map();
      rows.forEach((r) => {
        const person = String(r[kName] || "").trim(), project = String(r[kProj] || "").trim();
        const value = Number(String(kTime ? r[kTime] : r[kPct]).replace(",", ".").replace(/[^\d.\-]/g, "")) || 0;
        if (!person || !project || value <= 0) return;
        if (!byName.has(person)) byName.set(person, []);
        const list = byName.get(person);
        const same = list.find((x) => x.project === project);
        if (same) same.value += value; else list.push({ project, value });
      });
      if (!byName.size) return setToast("У файлі немає жодного рядка з годинами.");
      setRepFile({ name: file.name, column: kTime || kPct, people: [...byName].map(([person, list]) => ({ person, list })) });
    } catch (err) {
      setToast("Не вдалося прочитати файл: " + ((err && err.message) || "невідомий формат") + ". Приймаються .xlsx і .csv.");
    }
  }

  // Що з файлу зійшлося з довідником саме, а де потрібен вибір адміністратора.
  const repMatch = (() => {
    if (!repFile) return null;
    const projAuto = (name) => repAlias[name] || allProjects.find((p) => p.toLowerCase() === name.toLowerCase()) || "";
    const projOf = (name) => repPick.p[name] || projAuto(name);
    const byWords = employees.map((e) => ({ e, w: nameWords(e.name) }));
    const empAuto = (person) => {
      const saved = repPeople[person] && employees.find((e) => e.id === repPeople[person]);
      if (saved) return saved;
      const hits = byWords.filter((x) => samePerson(nameWords(person), x.w));
      return hits.length === 1 ? hits[0].e : null;
    };
    const empOf = (person) => (repPick.e[person] ? employees.find((e) => e.id === repPick.e[person]) : empAuto(person)) || null;
    const people = repFile.people.map((p) => ({ ...p, emp: empOf(p.person) }));
    const projects = uniq(repFile.people.flatMap((p) => p.list.map((x) => x.project)));
    return {
      people, projOf,
      ask: projects.filter((name) => !projAuto(name)),
      lost: repFile.people.filter((p) => !empAuto(p.person)).map((p) => p.person),
      ready: people.filter((p) => p.emp).length,
    };
  })();

  function allocFromReport(list, projOf) {
    const byProj = new Map();
    list.forEach((x) => { const p = projOf(x.project); if (p) byProj.set(p, (byProj.get(p) || 0) + x.value); });
    const sum = [...byProj.values()].reduce((x, v) => x + v, 0);
    if (!sum) return [];
    const rows = [...byProj].map(([project, v]) => ({ project, percent: num2((v * 100) / sum) }));
    // Дрібниці округлення віддаємо найбільшій частці, щоб у сумі вийшло рівно 100.
    const left = num2(100 - rows.reduce((x, r) => x + r.percent, 0));
    if (left) { const top = rows.slice().sort((a, b) => b.percent - a.percent)[0]; top.percent = num2(top.percent + left); }
    return rows.filter((r) => r.percent > 0);
  }

  function applyReport() {
    if (!isAdmin) return denied("завантажувати звіт годин може лише адміністратор");
    if (finClosed) return setToast("Місяць закрито — спершу відкрийте його.");
    if (!repMatch) return;
    const rows = repMatch.people.filter((p) => p.emp)
      .map((p) => ({ e: p.emp.id, a: allocFromReport(p.list, repMatch.projOf).map((r) => [r.project, r.percent]) }))
      .filter((r) => r.a.length);
    if (!rows.length) return setToast("Нема чого записати: жодного рядка не зіставлено.");
    const id = "fr_" + finKey;
    const rec = { id, kind: "report", monthKey: finKey, file: repFile.name, rows, updatedAt: nowISO(), updatedBy: user.name };
    setFin((p) => (p.some((x) => x.id === id) ? p.map((x) => (x.id === id ? rec : x)) : [...p, rec]));
    setSettings((st) => ({
      ...st,
      reportProjects: { ...(st.reportProjects || {}), ...repPick.p },
      reportPeople: { ...(st.reportPeople || {}), ...Object.fromEntries(repMatch.people.filter((p) => p.emp).map((p) => [p.person, p.emp.id])) },
    }));
    pushLog("завантажив звіт годин", finLabel(finMonth) + " · " + rows.length + " з " + repMatch.people.length);
    setToast("Записано з «" + repFile.name + "»: " + rows.length + " " + plural(rows.length, "людина", "людини", "людей") +
      (repMatch.lost.length ? " · не зіставлено: " + repMatch.lost.length : ""));
    setRepFile(null); setRepPick({ p: {}, e: {} });
  }

  function dropReport() {
    if (!isAdmin) return denied("прибрати звіт може лише адміністратор");
    if (finClosed) return setToast("Місяць закрито — спершу відкрийте його.");
    const id = "fr_" + finKey;
    setFin((p) => p.map((x) => (x.id === id ? { ...x, rows: [], updatedAt: nowISO(), updatedBy: user.name } : x)));
    pushLog("прибрав звіт годин", finLabel(finMonth));
    setToast("Звіт прибрано — цифри знову за табелем і переведеннями.");
  }

  function zpRow(r) {
    const parts = tagParts(r.alloc, codes);
    const sum = parts.reduce((x, t) => x + t.pct, 0);
    const noCode = parts.filter((t) => !t.code).map((t) => t.project);
    return {
      name: r.name, tag: r.tag ? "{prd:" + r.tag + "}" : "",
      status: noCode.length ? "без коду: " + noCode.join(", ") : sum === 100 ? "OK 100%" : "сума " + sum + "%",
      pct: Object.fromEntries(parts.filter((t) => t.code).map((t) => [t.code, t.pct])),
    };
  }
  function exportZp() {
    if (!finPicked.length) return setToast("Позначте галочками, чиї теги вивантажити.");
    if (tagSpanBad) return setToast("Перевірте дати проміжку: початок не пізніше кінця, не довше року.");
    const rows = finPicked.map(tagRow).map(zpRow);
    downloadXlsx("tegy-zp-" + (tagOn ? tagSpan.from + "_" + tagSpan.to : finKey) + ".xlsx", [
      { name: "Фіксовані теги", freeze: 1, cols: [34, ...CODES.map(() => 9), 34, 22],
        rows: [["Співробітник", ...CODES.map((c) => c + " %"), "Тег (авто)", "Статус"],
          ...rows.map((r) => [r.name, ...CODES.map((c) => (r.pct[c] ? r.pct[c] : "")), r.tag, r.status])] },
    ]);
    setToast("Вивантажено " + rows.length + " " + plural(rows.length, "рядок", "рядки", "рядків") + " для таблиці зарплат.");
  }
  /* Ті самі рядки, але прямо в Google Таблицю: сервер знає адресу скрипта й ключ. */
  async function loadZp() {
    if (!isAdmin || !tokenRef.current) return;
    try {
      const res = await fetch("/api/zp-sheet", { headers: { Authorization: "Bearer " + tokenRef.current }, cache: "no-store" });
      const d = await res.json().catch(() => ({}));
      setZpReady(!!d.ready);
    } catch (e) { /* не критично: лишиться вивантаження файлом */ }
  }
  async function sendZp() {
    if (!finPicked.length) return setToast("Позначте галочками, чиї теги надіслати.");
    if (tagSpanBad) return setToast("Перевірте дати проміжку: початок не пізніше кінця, не довше року.");
    const spanText = tagOn ? tagSpanLabel : finLabel(finMonth).toLowerCase() + " (зведено за місяць)";
    if (!window.confirm("Оновити теги в Google Таблиці для " + finPicked.length + " " +
      plural(finPicked.length, "людини", "людей", "людей") + " за " + spanText + "? Попередні значення в їхніх рядках буде замінено.")) return;
    // Рядки без жодного відсотка з кодом передавати нема чого — їх не шлемо, а одразу показуємо в підсумку.
    const all = finPicked.map((r) => ({ r: tagRow(r), z: zpRow(tagRow(r)) }));
    const zpLabel = tagOn ? tagSpanLabel : finLabel(finMonth);
    const empty = all.filter((x) => !Object.keys(x.z.pct).length);
    const send = all.filter((x) => Object.keys(x.z.pct).length);
    const skipped = empty.map((x) => ({ id: x.r.id, name: x.r.name, team: x.r.team,
      reason: x.r.alloc.length ? x.z.status : "немає даних — нема чого передати" }));
    if (!send.length) {
      setZpReport({ at: nowISO(), fk: finKey, month: zpLabel, total: all.length, done: 0, missing: skipped, other: [], unknown: 0 });
      return setToast("Нічого не надіслано: в обраних людей немає тегів із кодами.");
    }
    setZpBusy(true);
    try {
      const res = await fetch("/api/zp-sheet", {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + tokenRef.current },
        body: JSON.stringify({ rows: send.map((x) => x.z), period: { from: tagSpan.from, to: tagSpan.to, label: zpLabel, byMonth: !tagOn } }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "HTTP " + res.status);
      const done = (d.updated || 0) + (d.added || 0);
      const bad = (d.problems || []).map((p) => String(p));
      // Зіставляємо повідомлення скрипта з людьми за ПІБ.
      const low = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
      const used = new Set();
      const failed = [];
      send.forEach((x) => {
        const i = bad.findIndex((p, k) => !used.has(k) && low(p).includes(low(x.r.name)));
        if (i >= 0) { used.add(i); failed.push({ id: x.r.id, name: x.r.name, team: x.r.team, reason: bad[i] }); }
      });
      const other = bad.filter((p, k) => !used.has(k));
      const unknown = Math.max(0, send.length - done - failed.length - other.length);
      const missing = [...failed, ...skipped];
      setZpReport({ at: nowISO(), fk: finKey, month: zpLabel, total: all.length, done, missing, other, unknown });
      const notSent = missing.length + other.length + unknown;
      setToast("Оновлено в таблиці: " + done + " з " + all.length + (notSent ? " · не передано: " + notSent + " — список під кнопками" : ""));
      pushLog("надіслав теги в Google Таблицю", zpLabel + " · " + done + " з " + all.length +
        (missing.length ? " · не передано: " + missing.map((m) => m.name).join(", ") : ""));
    } catch (e) {
      setToast("Не вийшло надіслати: " + e.message);
    } finally { setZpBusy(false); }
  }
  const zpMissIds = new Set((zpReport && zpReport.fk === finKey ? zpReport.missing : []).map((m) => m.id));

  function exportFin() {
    const rows = finRows;
    const byProj = {};
    rows.forEach((r) => r.alloc.forEach((a) => {
      const p = (byProj[a.project] = byProj[a.project] || { fte: 0, people: 0 });
      p.fte += a.percent / 100; p.people++;
    }));
    const byCode = {};
    Object.entries(byProj).forEach(([p, v]) => { const k = codes[p] || "без коду"; byCode[k] = (byCode[k] || 0) + v.fte; });
    const h2 = "16–" + finDays;
    downloadXlsx("fin-oblik-" + finKey + ".xlsx", [
      { name: "Місяць " + finKey, freeze: 1, cols: [26, 24, 24, 30, 30, 44, 34, 34, 10, 14, 30, 20],
        rows: [["Співробітник", "Посада", "Команда", "01–15", h2, "Розподіл за місяць", "Тег за місяць", "Тег за розрахунком", "Разом, %", "Джерело", "Примітка", "Скоригував"],
          ...rows.map((r) => [r.name, r.position, r.team, r.t1, r.t2, r.alloc.length ? allocText(r.alloc) : "", r.tag, r.calcTag,
            r.total, r.manual ? "коригування" : r.miss || "розрахунок" + (r.expect ? "; за переведеннями " + r.expect : ""), r.note, r.manual ? r.by : ""])] },
      { name: "По проєктах", freeze: 1, cols: [30, 14, 12, 10],
        rows: [["Проєкт", "Код", "Ставок", "Людей"],
          ...Object.keys(byProj).sort((a, b) => a.localeCompare(b, "uk")).map((p) => [p, codes[p] || "", num2(byProj[p].fte), byProj[p].people])] },
      { name: "Навантаження команд", freeze: 1, cols: [28, 10, 12, ...finLoad.cols.map(() => 14)],
        rows: [["Команда", "Людей", "FTE", ...finLoad.cols.map((c) => c + (codes[c] ? " (" + codes[c] + ")" : ""))],
          ...finLoad.list.map((t) => [t.name, t.people, num2(t.fte), ...finLoad.cols.map((c) => (t.proj[c] ? num2(t.proj[c]) : ""))]),
          ["Разом", finLoad.total.people, num2(finLoad.total.fte), ...finLoad.cols.map((c) => num2(finLoad.total.proj[c]))]] },
      { name: "По кодах", freeze: 1, cols: [16, 12],
        rows: [["Код", "Ставок"], ...Object.entries(byCode).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, num2(v)])] },
      { name: "Коригування", freeze: 1, cols: [26, 24, 34, 34, 34, 20],
        rows: [["Співробітник", "Команда", "За розрахунком", "Після коригування", "Примітка", "Скоригував"],
          ...rows.filter((r) => r.manual).map((r) => [r.name, r.team, r.calcTag, r.tag, r.note, r.by])] },
      { name: "Статус", cols: [30, 18, 18],
        rows: [["Місяць", finLabel(finMonth)],
          ["Стан", finClosed ? "закрито · " + finClose.by + ", " + fmtDT(finClose.at) : "не закрито (чернетка)"],
          ["Як рахується", "01–15 × 15/" + finDays + " + " + h2 + " × " + (finDays - 15) + "/" + finDays + ", округлено до цілих"],
          [],
          ["Команда", "01–15 подано", h2 + " подано"],
          ...finData.pending.map((t) => [t.name, t.h1 ? "так" : "ні", t.h2 ? "так" : "ні"])] },
    ]);
  }

  function exportReport() {
    const num = (n) => Number(n.toFixed(2));
    const months = [["Місяць", "Переведень", "З розподілом на кілька проєктів", "People Partners"],
      ...report.months.map((m) => [m.label, m.count, m.splits, Object.entries(m.byPP).map(([k, v]) => k + " — " + v).join(", ")]),
      ["Разом", report.total, report.months.reduce((s, m) => s + m.splits, 0), ""]];
    const moves = [["Проєкт", "Прийшло, ставок", "Пішло, ставок", "Нетто", "Зараз людей", "Зараз ставок"],
      ...Object.keys(report.moves).sort((a, b) => a.localeCompare(b, "uk")).map((p) => {
        const m = report.moves[p], h = report.heads[p] || { people: 0, fte: 0 };
        return [p, num(m.in), num(m.out), num(m.in - m.out), h.people, num(h.fte)];
      })];
    const reasonRows = [["Підстава", "Переведень"], ...Object.entries(report.reasons).sort((a, b) => b[1] - a[1])];
    const ppRows = [["People Partner", "Переведень"], ...Object.entries(report.ppTotals).sort((a, b) => b[1] - a[1])];
    const detail = [["Дата", "Співробітник", "Було", "Стало", "Тип", "Повернення", "Підстава", "Коментар", "Подав", "Статус"],
      ...transfers.filter((t) => !t.cancelled && t.effectiveDate.slice(0, 4) === year)
        .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate))
        .map((t) => [fmt(t.effectiveDate), nameOf(t), allocText(t.from), allocText(t.to),
          t.temporary ? "тимчасове" : "постійне", t.temporary ? fmt(t.returnDate) : "", t.reason, t.note || "",
          t.partner, STATUS[statusOf(t, today)].label])];
    downloadXlsx("zvit-perevedennya-" + year + ".xlsx", [
      { name: "По місяцях", freeze: 1, cols: [14, 14, 28, 40], rows: months },
      { name: "Рух по проєктах", freeze: 1, cols: [26, 16, 14, 10, 14, 14], rows: moves },
      { name: "Підстави", freeze: 1, cols: [34, 14], rows: reasonRows },
      { name: "People Partners", freeze: 1, cols: [26, 14], rows: ppRows },
      { name: "Деталізація", freeze: 1, cols: [12, 24, 28, 28, 13, 13, 26, 24, 20, 14], rows: detail },
    ]);
  }

  /* ─── списки ────────────────────────────────────────────────────────── */
  const transfersOf = (id) => transfers.filter((t) => t.employeeId === id).length;
  const usesProject = (p) => transfers.filter((t) => allocMap(t.from)[p] || allocMap(t.to)[p]).length;
  const usesPartner = (p) => transfers.filter((t) => t.partner === p).length;
  const onProject = (p) => employees.filter((e) => allocMap(allocAt(e, transfers, today))[p]).length;
  const fteOn = (p) => employees.reduce((s, e) => s + (allocMap(allocAt(e, transfers, today))[p] || 0) / 100, 0);

  function addEmployee() {
    const n = newEmp.trim();
    if (!n) return setListNote("Впишіть ім'я співробітника.");
    if (employees.some((e) => String(e.name || "").trim().toLowerCase() === n.toLowerCase())) return setListNote("Такий співробітник уже є у списку.");
    const pr = (newEmpProject || "").trim();
    if (pr && !isAdmin && !allProjects.includes(pr)) return setListNote("Проєкту «" + pr + "» немає в довіднику. Оберіть наявний — нові проєкти додає адміністратор.");
    setEmployees((p) => [...p, { id: uid("e"), name: n, position: newEmpPosition.trim(), base: pr, updatedAt: nowISO() }]);
    if (pr && !allProjects.includes(pr)) { setProjects((x) => [...x, pr]); untomb("p:" + pr); }
    setNewEmp(""); setNewEmpPosition("");
    setListNote(n + (pr ? " доданий(а) на проєкт «" + pr + "»." : " доданий(а) без проєкту — не розподілено."));
    pushLog("додав співробітника", n);
  }
  function renameEmployee(id, name) {
    if (employees.some((e) => e.id !== id && e.name.toLowerCase() === name.toLowerCase())) return setListNote("Ім'я «" + name + "» вже зайняте.");
    setEmployees((p) => p.map((e) => (e.id === id ? { ...e, name, updatedAt: nowISO() } : e)));
    setTransfers((p) => p.map((t) => (t.employeeId === id ? { ...t, employeeName: name, updatedAt: nowISO() } : t)));
  }
  function removeEmployee(id) {
    if (!isAdmin) return denied("прибирати людей зі списку може лише адміністратор");
    const e = employees.find((x) => x.id === id), n = transfersOf(id);
    setEmployees((p) => p.filter((x) => x.id !== id));
    tomb("e:" + id);
    if (selectedId === id) setSelectedId(employees.filter((x) => x.id !== id)[0]?.id || "");
    if (cardId === id) setCardId(null);
    setListNote(n ? "Співробітника прибрано зі списку. " + n + " записів лишились у журналі." : "Співробітника прибрано зі списку.");
    pushLog("прибрав співробітника", e?.name || id);
  }
  const [pmImport, setPmImport] = useState(null);
  const pmParsed = useMemo(() => (pmImport == null ? null : parsePmLines(pmImport, activeProjects.concat(allProjects.filter((p) => !activeProjects.includes(p))))), [pmImport, allProjects, activeProjects]);
  function applyPmImport() {
    if (!pmParsed || !pmParsed.rows.length) return;
    pmParsed.rows.forEach((r) => setPM(r.project, r.pm));
    setToast("PM призначено на " + pmParsed.rows.length + " проєктах.");
    setPmImport(null);
  }
  const renameIn = (a, oldName, name) => asAlloc(a).map((x) => (x.project === oldName ? { ...x, project: name } : x));
  function setPM(project, raw) {
    const pm = pmNormalize(raw); // кілька PM — через «;», зайві пробіли й дублі прибираємо
    if (pm === (pms[project] || "")) return;
    setPms((p) => ({ ...p, [project]: pm }));
    setTransfers((p) => p.map((t) => {
      const list = t.approvals || [];
      if (!list.some((a) => a.project === project && a.status === "pending")) return t;
      return { ...t, updatedAt: nowISO(), approvals: list.map((a) => (a.project === project && a.status === "pending" ? { ...a, pm } : a)) };
    }));
    pushLog("призначив PM", project + " → " + pm);
  }
  function moveProject(name, dir) {
    const list = [...orderedProjects];
    const i = list.indexOf(name), j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    list[i] = list[j]; list[j] = name;
    const at = nowISO();
    // Записуємо порядок усім проєктам разом — так він однозначний.
    setProjectMeta((m) => { const n = { ...m }; list.forEach((p, k) => { n[p] = { ...(n[p] || {}), order: k, updatedAt: at }; }); return n; });
  }
  function toggleProjectActive(p) {
    if (!isAdmin) return denied("змінювати проєкти може лише адміністратор");
    const off = !offProject(p);
    if (off && onProject(p) > 0 && !window.confirm("На проєкті «" + p + "» зараз " + onProject(p) + " " + plural(onProject(p), "людина", "людини", "людей") + ". Позначити неактивним? Їх треба буде перевести: новий розподіл на цей проєкт уже не вибрати.")) return;
    setProjectMeta((m) => ({ ...m, [p]: { ...(m[p] || {}), inactive: off, updatedAt: nowISO() } }));
    pushLog(off ? "позначив проєкт неактивним" : "повернув проєкт в активні", p);
  }
  function setCode(project, code) {
    setCodes((c) => ({ ...c, [project]: code.trim().toLowerCase() }));
    pushLog("змінив код проєкту", project + " → " + code);
  }
  function renameProject(oldName, name) {
    if (allProjects.some((p) => p !== oldName && p.toLowerCase() === name.toLowerCase())) return setListNote("Проєкт «" + name + "» уже є.");
    setProjects((p) => p.map((x) => (x === oldName ? name : x)));
    tomb("p:" + oldName); untomb("p:" + name);
    setPms((m) => { const n = { ...m }; if (n[oldName]) { n[name] = n[oldName]; delete n[oldName]; } return n; });
    setCodes((m) => { const n = { ...m }; if (n[oldName]) { n[name] = n[oldName]; delete n[oldName]; } return n; });
    setProjectMeta((m) => { const at = nowISO(); const n = { ...m }; if (n[oldName]) { n[name] = { ...n[oldName], updatedAt: at }; n[oldName] = { ...n[oldName], order: undefined, updatedAt: at }; } return n; });
    setTeams((p) => p.map((t) => ({ ...t, alloc: (t.alloc || []).map((r) => (r.project === oldName ? { ...r, project: name } : r)) })));
    setTransfers((p) => p.map((t) => ({ ...t, approvals: (t.approvals || []).map((a) => (a.project === oldName ? { ...a, project: name } : a)) })));
    setEmployees((p) => p.map((e) => ({ ...e, updatedAt: nowISO(), base: typeof e.base === "string" ? (e.base === oldName ? name : e.base) : renameIn(e.base, oldName, name) })));
    setTransfers((p) => p.map((t) => ({ ...t, updatedAt: nowISO(), from: renameIn(t.from, oldName, name), to: renameIn(t.to, oldName, name) })));
    pushLog("перейменував проєкт", oldName + " → " + name);
  }
  function addProject() {
    const n = newProject.trim();
    if (!n) return setListNote("Впишіть назву проєкту.");
    if (allProjects.some((p) => p.toLowerCase() === n.toLowerCase())) return setListNote("Такий проєкт уже є.");
    setProjects((p) => [...p, n]); untomb("p:" + n); setNewProject(""); setListNote("Проєкт «" + n + "» додано."); pushLog("додав проєкт", n);
  }
  function removeProject(p) {
    if (!isAdmin) return denied("прибирати проєкти може лише адміністратор");
    if (onProject(p) > 0) return setListNote("На проєкті «" + p + "» ще є люди. Спершу переведіть їх.");
    setProjects((x) => x.filter((v) => v !== p)); tomb("p:" + p);
    setListNote(usesProject(p) ? "Проєкт прибрано зі списку, в історії переведень він лишився." : "Проєкт прибрано.");
    pushLog("прибрав проєкт", p);
  }
  function renamePartner(oldName, name) {
    if (partners.some((p) => p !== oldName && p.toLowerCase() === name.toLowerCase())) return setListNote("Такий People Partner уже є.");
    setPartners((p) => p.map((x) => (x === oldName ? name : x)));
    tomb("pp:" + oldName); untomb("pp:" + name);
    setTransfers((p) => p.map((t) => (t.partner === oldName ? { ...t, partner: name, updatedAt: nowISO() } : t)));
    setAdmins((p) => p.map((x) => (x === oldName ? name : x)));
    if (user?.name === oldName) setUser((u) => ({ ...u, name }));
  }
  function addPartner() {
    const n = newPartner.trim();
    if (!n) return setListNote("Впишіть ім'я People Partner.");
    if (partners.some((p) => p.toLowerCase() === n.toLowerCase())) return setListNote("Такий People Partner уже є.");
    setPartners((p) => [...p, n]); untomb("pp:" + n); setNewPartner(""); setListNote(n + " доданий(а) до тих, хто подає переведення.");
  }
  function removePartner(p) {
    if (!isAdmin) return denied("прибирати People Partners може лише адміністратор");
    if (partners.length === 1) return setListNote("Має лишитись хоча б один People Partner.");
    setPartners((x) => x.filter((v) => v !== p)); tomb("pp:" + p);
    setListNote(usesPartner(p) ? "Прибрано зі списку, в історії переведень ім'я лишилось." : "Прибрано зі списку.");
  }

  const usesReason = (r) => transfers.filter((t) => t.reason === r).length;
  function renameReason(oldName, name) {
    if (allReasons.some((x) => x !== oldName && x.toLowerCase() === name.toLowerCase())) return setListNote("Така підстава вже є.");
    setReasons((p) => p.map((x) => (x === oldName ? name : x)));
    tomb("r:" + oldName); untomb("r:" + name);
    setTransfers((p) => p.map((t) => (t.reason === oldName ? { ...t, reason: name, updatedAt: nowISO() } : t)));
    if (reason === oldName) setReason(name);
    pushLog("перейменував підставу", oldName + " → " + name);
  }
  function addReason() {
    const n = newReason.trim();
    if (!n) return setListNote("Впишіть підставу.");
    if (allReasons.some((x) => x.toLowerCase() === n.toLowerCase())) return setListNote("Така підстава вже є.");
    setReasons((p) => [...p, n]); untomb("r:" + n); setNewReason(""); setListNote("Підставу «" + n + "» додано.");
    pushLog("додав підставу", n);
  }
  function removeReason(r) {
    if (!isAdmin) return denied("прибирати підстави може лише адміністратор");
    if (reasons.length === 1) return setListNote("Має лишитись хоча б одна підстава.");
    setReasons((p) => p.filter((x) => x !== r)); tomb("r:" + r);
    setListNote(usesReason(r) ? "Підставу прибрано зі списку, у старих записах вона лишилась." : "Підставу прибрано.");
    pushLog("прибрав підставу", r);
  }

  async function handleFile(file) {
    setImportError(""); setPreview(null);
    try {
      const isCsv = /\.csv$/i.test(file.name);
      const wb = isCsv ? XLSX.read(await file.text(), { type: "string" }) : XLSX.read(await file.arrayBuffer(), { type: "array" });
      const pick = (keys) => wb.SheetNames.find((n) => keys.some((k) => n.toLowerCase().includes(k)));
      const rowsOf = (n) => (n ? XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, blankrows: false, defval: "" }) : []);
      const parsed = parseEmployeeRows(rowsOf(pick(["співроб", "spivrob", "employee", "люди"]) || wb.SheetNames[0]));
      if (!parsed.list.length) return setImportError("У файлі не знайшли жодного співробітника. Потрібен стовпчик з іменем — «Ім'я та прізвище» або пара «Ім'я» + «Прізвище».");
      setPreview({
        fileName: file.name, ...parsed,
        projectCol: (() => {
          const c = parsed.candidates.find((x) => RE.location.test(x.head)) || parsed.candidates[0];
          return c ? String(c.i) : "";
        })(),
        fallback: "",
        projects: parseSimpleList(rowsOf(pick(["проєкт", "проект", "project"]))),
        partners: parseSimpleList(rowsOf(pick(["partner", "партнер"]))),
      });
    } catch (err) {
      setImportError("Не вдалося прочитати файл: " + (err?.message || "невідомий формат") + ". Приймаються .xlsx і .csv.");
    }
  }
  const resolveImport = (p) => p.list.map((x) => {
    if (x.alloc) return { ...x, alloc: x.alloc };
    const fromCol = p.projectCol !== "" ? norm(x.raw[p.projectCol]) : "";
    const pr = fromCol || p.fallback || "";
    return { ...x, alloc: pr ? [{ project: pr, percent: 100 }] : [] };
  });

  function applyImport(mode) {
    if (!preview) return;
    if (mode === "replace" && !isAdmin) return denied("замінити весь список може лише адміністратор");
    if (!isAdmin) {
      const newProj = uniq([...preview.projects, ...resolveImport(preview).flatMap((x) => asAlloc(x.alloc).map((a) => a.project))]).filter((p) => p && !allProjects.includes(p));
      if (newProj.length) return setListNote("У файлі є проєкти, яких немає в довіднику: " + newProj.slice(0, 5).join(", ") + (newProj.length > 5 ? "…" : "") + ". Нові проєкти додає адміністратор — попросіть додати їх або виправте файл.");
      const newPp = preview.partners.filter((p) => !partners.includes(p));
      if (newPp.length) return setListNote("У файлі є People Partners, яких немає в довіднику: " + newPp.slice(0, 5).join(", ") + ". Їх додає адміністратор.");
    }
    const byName = new Map(employees.map((e) => [e.name.toLowerCase(), e]));
    const byExt = new Map(employees.filter((e) => e.extId).map((e) => [String(e.extId), e]));
    let added = 0;
    const incoming = resolveImport(preview).map((x) => {
      const old = (x.extId && byExt.get(String(x.extId))) || byName.get(x.name.toLowerCase());
      if (!old) added++;
      return {
        id: old ? old.id : uid("e"), name: x.name, base: x.alloc, updatedAt: nowISO(),
        extId: x.extId || (old && old.extId) || "",
        position: x.position || (old && old.position) || "",
        location: x.location || (old && old.location) || "",
      };
    });
    const seen = new Map();
    incoming.forEach((e) => seen.set(e.name.toLowerCase(), e));
    const merged = mode === "replace" ? Array.from(seen.values())
      : [...employees.filter((e) => !seen.has(e.name.toLowerCase())), ...Array.from(seen.values())];
    const used = incoming.flatMap((e) => asAlloc(e.base).map((x) => x.project));
    setProjects(uniq(mode === "replace" ? [...preview.projects, ...used] : [...projects, ...preview.projects, ...used]));
    if (preview.partners.length) setPartners(uniq(mode === "replace" ? preview.partners : [...partners, ...preview.partners]));
    setEmployees(merged);
    if (!merged.some((e) => e.id === selectedId)) setSelectedId(merged[0]?.id || "");
    const gone = mode === "replace" ? employees.filter((e) => !seen.has(e.name.toLowerCase())) : [];
    gone.forEach((e) => tomb("e:" + e.id));
    const dropped = gone.length;
    setPreview(null);
    const msg = "Завантажено " + incoming.length + ": " + added + " нових, " + (incoming.length - added) + " оновлено" + (dropped ? ", " + dropped + " прибрано" : "") + ".";
    setListNote(msg); pushLog("залив список із файлу", preview.fileName + " — " + msg);
  }

  const counts = {
    planned: transfers.filter((t) => statusOf(t, today) === "planned").length,
    month: transfers.filter((t) => !t.cancelled && monthKey(t.effectiveDate) === monthKey(today)).length,
    split: employees.filter((e) => allocAt(e, transfers, today).length > 1).length,
  };

  const css = `
    .td *, .td *::before, .td *::after { box-sizing: border-box; }
    .td button, .td input, .td select, .td textarea { font: inherit; color: inherit; }
    .td :focus-visible { outline: 2px solid ${C.signal}; outline-offset: 2px; border-radius: 6px; }
    .td input[type="text"], .td input[type="date"], .td input[type="number"], .td input[type="password"], .td select, .td textarea {
      width: 100%; background: ${C.surface}; border: 1px solid ${C.line};
      border-radius: 8px; padding: 8px 11px; color: ${C.ink}; min-height: 38px; transition: border-color .12s, box-shadow .12s;
    }
    .td input:focus, .td select:focus, .td textarea:focus { outline: none; border-color: ${C.signal}; box-shadow: 0 0 0 3px ${C.signalSoft}; }
    .td input:disabled, .td select:disabled { background: #F8FAFC; color: ${C.muted}; }
    .td button:disabled { opacity: .55; cursor: default !important; }
    .td h2, .td h3 { letter-spacing: -0.015em; }

    /* оболонка: бічне меню + робоча зона */
    .td.shell { display: flex; align-items: stretch; }
    .td .side { width: 240px; flex: none; background: #0B1733; color: #C7D2E4; display: flex; flex-direction: column;
      position: sticky; top: 0; height: 100vh; padding: 18px 12px; }
    .td .brand { display: flex; align-items: center; gap: 11px; padding: 4px 8px 22px; }
    .td .logo { width: 34px; height: 34px; border-radius: 9px; display: grid; place-items: center; font-weight: 700; color: #fff;
      background: linear-gradient(135deg, #3B82F6, #1D4ED8); box-shadow: 0 4px 12px rgba(37,99,235,.35); }
    .td .sideNav { display: flex; flex-direction: column; gap: 2px; flex: 1; }
    .td .sideItem { display: flex; align-items: center; gap: 11px; width: 100%; text-align: left; cursor: pointer; border: none;
      background: transparent; color: #AEBBD3; padding: 9px 12px; border-radius: 8px; font-size: 14px; font-weight: 500; position: relative; }
    .td .sideItem:hover { background: rgba(255,255,255,.06); color: #fff; }
    .td .sideItem.on { background: #17274F; color: #fff; }
    .td .sideItem.on::before { content: ""; position: absolute; left: -12px; top: 8px; bottom: 8px; width: 3px; border-radius: 0 3px 3px 0; background: #3B82F6; }
    .td .sideBadge { background: #F59E0B; color: #1F1300; border-radius: 10px; padding: 1px 7px; font-size: 11.5px; font-weight: 700; }
    .td .sideUser { display: flex; align-items: center; gap: 10px; padding: 12px 8px 4px; border-top: 1px solid rgba(255,255,255,.08); margin-top: 12px; }
    .td .avatar { width: 32px; height: 32px; border-radius: 50%; background: #1E3A8A; color: #DBEAFE; display: grid; place-items: center; font-size: 12px; font-weight: 700; flex: none; }
    .td .sideOut { cursor: pointer; background: none; border: none; color: #8A9BB8; padding: 6px; border-radius: 6px; display: grid; place-items: center; }
    .td .sideOut:hover { color: #fff; background: rgba(255,255,255,.08); }
    .td .work { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .td .side { transition: width .18s ease, padding .18s ease; }
    .td .sideToggle { display: flex; align-items: center; gap: 11px; cursor: pointer; background: none; border: none; color: #8A9BB8;
      padding: 9px 12px; border-radius: 8px; font-size: 13px; width: 100%; text-align: left; }
    .td .sideToggle:hover { color: #fff; background: rgba(255,255,255,.06); }
    .td .sideLabel { white-space: nowrap; overflow: hidden; }
    .td .side.min { width: 68px; padding-left: 10px; padding-right: 10px; }
    .td .side.min .sideLabel { display: none; }
    .td .side.min .brand { padding: 4px 7px 22px; }
    .td .side.min .sideItem, .td .side.min .sideToggle { justify-content: center; padding: 10px 0; }
    .td .side.min .sideItem.on::before { left: -10px; }
    .td .side.min .sideBadge { position: absolute; top: 2px; right: 4px; padding: 0 5px; font-size: 10px; }
    .td .side.min .sideUser { flex-direction: column; gap: 6px; padding: 12px 0 4px; }
    .td .topbar { background: ${C.surface}; border-bottom: 1px solid ${C.line}; padding: 16px 28px 0; position: sticky; top: 0; z-index: 5; }
    .td .topbar > div:first-child { padding-bottom: 14px; }
    .td .stats { display: flex; gap: 8px; flex-wrap: wrap; margin-left: auto; }
    .td .stats span { background: #F1F5F9; border-radius: 999px; padding: 4px 10px; font-size: 12.5px; color: ${C.ink2}; white-space: nowrap; }
    .td .stats b { font-weight: 700; color: ${C.ink}; margin-right: 2px; }
    .td .syncBtn { display: inline-flex; align-items: center; gap: 7px; cursor: pointer; background: none; border: 1px solid ${C.line};
      border-radius: 999px; padding: 5px 11px; font-size: 12.5px; white-space: nowrap; }
    .td .syncBtn:hover { border-color: #CBD5E1; background: #F8FAFC; }
    .td .dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }
    .td .subTabs { display: flex; gap: 22px; overflow-x: auto; scrollbar-width: none; }
    .td .subTab { cursor: pointer; background: none; border: none; padding: 10px 0 11px; font-size: 14px; color: ${C.muted}; font-weight: 500;
      border-bottom: 2px solid transparent; white-space: nowrap; }
    .td .subTab:hover { color: ${C.ink}; }
    .td .subTab.on { color: ${C.signal}; border-bottom-color: ${C.signal}; font-weight: 600; }

    .td .route { display: grid; grid-template-columns: 1fr 132px 1fr; align-items: start; }
    .td .spine { position: relative; display: grid; place-items: center; align-self: stretch; }
    .td .spine::before { content: ""; position: absolute; left: 50%; top: -18px; bottom: -18px; border-left: 1px dashed ${C.line}; }
    .td .rosterItem:hover { background: #F8FAFC; }
    .td table { border-collapse: separate; border-spacing: 0; width: 100%; }
    .td th, .td td { text-align: left; padding: 10px 14px; vertical-align: middle; }
    .td th { font-size: 11.5px; font-weight: 600; color: ${C.muted}; text-transform: uppercase; letter-spacing: .04em;
      background: #F8FAFC; border-bottom: 1px solid ${C.line}; white-space: nowrap; }
    .td td { border-bottom: 1px solid ${C.lineSoft}; font-size: 13.5px; }
    .td tbody tr:hover td { background: #F8FAFC; }
    .td .num { font-variant-numeric: tabular-nums; }
    .td .del { cursor: pointer; background: none; border: none; color: ${C.muted}; padding: 4px 6px; border-radius: 6px; }
    .td .del:hover { color: ${C.stop}; background: ${C.stopSoft}; }
    .td .ghost { cursor: pointer; background: ${C.surface}; border: 1px solid ${C.line}; border-radius: 8px; padding: 8px 13px; color: ${C.ink2}; font-weight: 500; }
    .td .ghost:hover { border-color: #CBD5E1; background: #F8FAFC; color: ${C.ink}; }
    .td .link { cursor: pointer; background: none; border: none; padding: 0; color: ${C.signal}; text-decoration: none; font-weight: 500; }
    .td .link:hover { text-decoration: underline; }
    @media (max-width: 900px) {
      .td.shell { flex-direction: column; }
      .td .side { width: 100%; height: auto; position: static; flex-direction: row; align-items: center; padding: 10px 12px; gap: 8px; overflow-x: auto; }
      .td .brand { padding: 0 8px 0 0; }
      .td .brand > div { display: none; }
      .td .sideNav { flex-direction: row; }
      .td .sideItem { white-space: nowrap; width: auto; }
      .td .sideItem.on::before { display: none; }
      .td .sideUser { border: none; margin: 0; padding: 0; }
      .td .sideUser > div { display: none; }
      .td .sideToggle { display: none; }
      .td .side.min { width: 100%; }
      .td .side.min .sideLabel { display: inline; }
      .td .topbar { position: static; padding: 14px 16px 0; }
      .td .cols { grid-template-columns: 1fr !important; }
      .td .route { grid-template-columns: 1fr; }
      .td .spine { height: 30px; }
      .td .spine::before { left: 22px; top: 0; bottom: 0; }
    }
    @media (prefers-reduced-motion: reduce) { .td * { transition: none !important; animation: none !important; } }
  `;
  const label = { fontSize: 12, fontWeight: 600, color: C.muted, marginBottom: 6, display: "block" };
  const card = { background: C.surface, border: "1px solid " + C.line, borderRadius: 10, boxShadow: "0 1px 2px rgba(15,23,42,.04)" };
  const chip = (on) => ({ cursor: "pointer", padding: "6px 13px", borderRadius: 999, fontSize: 13,
    border: "1px solid " + (on ? C.ink2 : C.line), background: on ? C.ink : C.surface, color: on ? "#fff" : C.ink2 });
  const addBtn = { cursor: "pointer", background: C.signal, color: "#fff", border: "none", borderRadius: 8, padding: "9px 16px", fontWeight: 600, whiteSpace: "nowrap" };

  if (!ready) {
    return <div style={{ background: C.paper, minHeight: "100vh", display: "grid", placeItems: "center", fontFamily: SANS, color: C.muted }}>Завантажуємо журнал переведень…</div>;
  }

  /* ─── ВХІД ──────────────────────────────────────────────────────────── */
  if (!user) {
    return (
      <div className="td" style={{ background: "linear-gradient(160deg, #0B1733 0%, #16244A 45%, #F5F7FB 45.1%)", minHeight: "100vh", fontFamily: SANS, color: C.ink, fontSize: 14, display: "grid", placeItems: "center", padding: 24 }}>
        <style>{css}</style>
        <div style={{ ...card, padding: 32, width: "100%", maxWidth: 420, boxShadow: "0 20px 50px rgba(15,23,42,.18)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span style={{ width: 40, height: 40, borderRadius: 10, display: "grid", placeItems: "center", fontWeight: 700, color: "#fff", fontSize: 18,
              background: "linear-gradient(135deg, #3B82F6, #1D4ED8)", boxShadow: "0 4px 12px rgba(37,99,235,.35)" }} aria-hidden="true">A</span>
            <div>
              <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700, letterSpacing: "-0.015em" }}>Allocate</h1>
              <div style={{ color: C.muted, fontSize: 12.5 }}>переведення · табель · відомості ЗП</div>
            </div>
          </div>
          <p style={{ color: C.ink2, marginTop: 20 }}>Увійдіть під своїм обліковим записом.</p>

          <div style={{ marginTop: 20 }}>
            <label style={label} htmlFor="username">Логін</label>
            <input id="username" type="text" autoComplete="username" value={loginName}
              onChange={(e) => { setLoginName(e.target.value); setLoginError(""); }}
              onKeyDown={(e) => e.key === "Enter" && enter()} placeholder="напр. taras.mamai" />
          </div>
          <div style={{ marginTop: 14 }}>
            <label style={label} htmlFor="pwd">Пароль</label>
            <input id="pwd" type="password" autoComplete="current-password" value={loginPassword}
              onChange={(e) => { setLoginPassword(e.target.value); setLoginError(""); }}
              onKeyDown={(e) => e.key === "Enter" && enter()} placeholder="Пароль" />
          </div>
          {loginError && <p role="alert" style={{ marginTop: 12, marginBottom: 0, color: C.stop }}>{loginError}</p>}
          <button onClick={enter} disabled={loginBusy} style={{ ...addBtn, background: C.signal, width: "100%", padding: "12px 16px", marginTop: 18, fontWeight: 600, opacity: loginBusy ? 0.6 : 1 }}>{loginBusy ? "Входимо…" : "Увійти"}</button>
        </div>
      </div>
    );
  }
  async function enter() {
    const n = loginName.trim();
    if (!n) return setLoginError("Введіть логін.");
    if (!loginPassword) return setLoginError("Введіть пароль.");
    setLoginBusy(true);
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: n, password: loginPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setLoginError(data.error || "Не вдалося увійти."); return; }
      signIn({ name: data.name, username: n.toLowerCase(), email: "", source: "manual", token: data.token, role: data.role, isAdmin: !!data.isAdmin });
    } catch (e) {
      setLoginError("Немає з'єднання з сервером.");
    } finally {
      setLoginBusy(false);
    }
  }

  if (role === "pm") {
    return <PmDesk user={user} token={tokenRef.current} onSignOut={signOut} onApiError={onApiError} />;
  }
  if (!isAdmin && !isHrd && !isAcc) {
    return (
      <TeamDesk
        user={user}
        token={tokenRef.current}
        onSignOut={signOut}
        onApiError={onApiError}
      />
    );
  }

  return (
    <div className="td shell" style={{ background: C.paper, minHeight: "100vh", fontFamily: SANS, color: C.ink, fontSize: 14 }}>
      <style>{css}</style>
      {(() => {
        /* Навігація: розділи — у бічному меню, вкладки розділу — над сторінкою. */
        const allowed = (k) => isAcc ? k === "pay" || k === "lists" : isAdmin || !["approve", "lists", "fin", "req", "remind", "pay", "loans", "recon", "hr"].includes(k);
        const loansPending = loans.filter((l) => l.status === "pending").length;
        const TABS = {
          form: "Нове переведення", journal: "Журнал",
          approve: "Погодження" + (myPending.length ? " · " + myPending.length : ""),
          req: "Заявки" + (newRequests.length ? " · " + newRequests.length : ""),
          loans: "Факт по переведеннях" + (loansPending ? " · " + loansPending : ""),
          recon: "Звірка PM",
          teams: "Табель команд", remind: "Нагадування", fin: "Місяць · фін. облік", report: "Звіт по місяцях",
          snap: "Зріз на дату", hr: "HR-метрики", lists: "Довідник", pay: "Відомості ЗП",
        };
        const pfOpen = ((pf && pf.changes) || []).filter((x) => x.status === "new").length;
        const SECTIONS = [
          { k: "moves", label: "Переведення", icon: "moves", tabs: ["form", "journal", "approve", "req", "loans", "recon"], badge: (isAdmin ? myPending.length + newRequests.length + loansPending : 0) },
          { k: "sheet", label: "Табель", icon: "sheet", tabs: ["teams", "remind", "fin", "report"] },
          { k: "pay", label: "Відомості ЗП", icon: "pay", tabs: ["pay"] },
          { k: "snap", label: "Зріз на дату", icon: "snap", tabs: ["snap"] },
          { k: "hr", label: "HR-метрики", icon: "hr", tabs: ["hr"] },
          { k: "lists", label: "Довідник", icon: "lists", tabs: ["lists"], badge: isAdmin ? pfOpen : 0 },
        ].map((x) => ({ ...x, tabs: x.tabs.filter(allowed) })).filter((x) => x.tabs.length);
        const cur = SECTIONS.find((x) => x.tabs.includes(tab)) || SECTIONS[0];
        const initials = (user.name || "?").split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
        return (
          <>
            <aside className={"side" + (sideMin ? " min" : "")} aria-label="Розділи">
              <div className="brand">
                <span className="logo" aria-hidden="true">A</span>
                <div className="sideLabel">
                  <div style={{ fontWeight: 700, fontSize: 15, color: "#fff", letterSpacing: "-0.01em" }}>Allocate</div>
                  <div style={{ fontSize: 11.5, color: "#8A9BB8" }}>переведення · табель · ЗП</div>
                </div>
              </div>
              <nav className="sideNav">
                {SECTIONS.map((x) => {
                  const on = x === cur;
                  return (
                    <button key={x.k} className={"sideItem" + (on ? " on" : "")} aria-current={on} title={sideMin ? x.label : undefined}
                      onClick={() => setTab(lastTab.current[x.k] && x.tabs.includes(lastTab.current[x.k]) ? lastTab.current[x.k] : x.tabs[0])}>
                      <NavIcon name={x.icon} />
                      <span className="sideLabel" style={{ flex: 1 }}>{x.label}</span>
                      {x.badge ? <span className="sideBadge">{x.badge}</span> : null}
                    </button>
                  );
                })}
              </nav>
              <button className="sideToggle" onClick={toggleSide} aria-label={sideMin ? "Розгорнути меню" : "Згорнути меню"} title={sideMin ? "Розгорнути меню" : "Згорнути меню"}>
                <NavIcon name={sideMin ? "expand" : "collapse"} />
                <span className="sideLabel">Згорнути меню</span>
              </button>
              <div className="sideUser">
                <span className="avatar" aria-hidden="true" title={sideMin ? user.name + " · " + ROLE_LABEL[role] : undefined}>{initials}</span>
                <div className="sideLabel" style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ color: "#fff", fontWeight: 600, fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{user.name}</div>
                  <div style={{ fontSize: 11.5, color: "#8A9BB8" }}>{ROLE_LABEL[role]}</div>
                </div>
                <button className="sideOut" onClick={signOut} title="Вийти" aria-label="Вийти"><NavIcon name="out" /></button>
              </div>
            </aside>

            <div className="work">
              <header className="topbar">
                <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12, color: C.muted, fontWeight: 500 }}>{cur.label}</div>
                    <h1 style={{ margin: "2px 0 0", fontSize: 20, fontWeight: 700, letterSpacing: "-0.015em" }}>{TABS[tab] ? TABS[tab].replace(/ · \d+$/, "") : cur.label}</h1>
                  </div>
                  {!isAcc && (
                    <div className="num stats">
                      <span><b>{counts.month}</b> цього місяця</span>
                      <span><b>{counts.planned}</b> заплановано</span>
                      <span><b>{counts.split}</b> на кількох проєктах</span>
                      {awaiting.length > 0 && <span style={{ color: C.warn }}><b>{awaiting.length}</b> без погодження</span>}
                      {objected.length > 0 && <span style={{ color: C.stop }}><b>{objected.length}</b> із запереченням</span>}
                    </div>
                  )}
                  <button className="syncBtn" onClick={() => syncNow(false)} disabled={offline}
                    title={offline ? "Спільне сховище недоступне" : "Оновити дані зі спільного сховища"}
                    style={{ color: syncState === "error" ? C.stop : C.muted }}>
                    <span className="dot" style={{ background: syncState === "error" ? C.stop : syncState === "saving" ? C.warn : "#16A34A" }} />
                    {offline ? "лише ця вкладка"
                      : syncState === "saving" ? "синхронізуємо…"
                      : syncState === "error" ? "збій синхронізації — ще раз"
                      : syncAt ? "оновлено о " + pad(syncAt.getHours()) + ":" + pad(syncAt.getMinutes()) : "синхронізувати"}
                  </button>
                </div>
                {cur.tabs.length > 1 && (
                  <nav aria-label={cur.label} className="subTabs">
                    {cur.tabs.map((k) => (
                      <button key={k} onClick={() => setTab(k)} aria-current={tab === k} className={"subTab" + (tab === k ? " on" : "")}>{TABS[k]}</button>
                    ))}
                  </nav>
                )}
              </header>

      <main style={{ maxWidth: 1320, margin: "0 auto", padding: "24px 28px 40px" }}>
        {!persistent && (
          <p role="alert" style={{ margin: "0 0 18px", background: C.warnSoft, border: "1px solid #FED7AA", borderRadius: 8, padding: "12px 14px", color: C.warn }}>
            Сховище не підключене: сервер тримає дані в пам'яті й втратить їх при перезапуску. Підключіть Redis у Vercel → Storage.
          </p>
        )}

        {/* ── НОВЕ ПЕРЕВЕДЕННЯ ── */}
        {tab === "form" && employees.length === 0 && (
          <section style={{ ...card, padding: 40, textAlign: "center" }}>
            <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 20, fontWeight: 600 }}>Довідник співробітників порожній</h2>
            <p style={{ color: C.ink2, maxWidth: 520, margin: "10px auto 0" }}>
              Залийте вигрузку зі своєї HR-системи — Excel або CSV — і люди з'являться тут разом із посадами та проєктами.
            </p>
            <div style={{ display: "flex", gap: 10, justifyContent: "center", marginTop: 20, flexWrap: "wrap" }}>
              {isAdmin && <button style={{ ...addBtn, background: C.signal, padding: "12px 22px", fontWeight: 600 }}
                onClick={() => { setTab("lists"); setBook("emp"); }}>Перейти до довідника</button>}
              <button className="ghost" onClick={() => buildTemplate(allProjects, partners)}>Завантажити шаблон</button>
            </div>
          </section>
        )}

        {tab === "form" && employees.length > 0 && (
          <div className="cols" style={{ display: "grid", gridTemplateColumns: "300px 1fr", gap: 20, alignItems: "start" }}>
            <aside style={{ ...card, overflow: "hidden", position: "sticky", top: 16 }}>
              <div style={{ padding: 12, borderBottom: "1px solid " + C.lineSoft }}>
                <input type="text" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Пошук за ім'ям або проєктом" aria-label="Пошук співробітника" />
              </div>
              <div style={{ maxHeight: 480, overflowY: "auto" }}>
                {roster.length === 0 && <p style={{ padding: 16, color: C.muted, margin: 0 }}>Нікого не знайшли.</p>}
                {roster.map((e) => {
                  const on = e.id === selectedId;
                  return (
                    <button key={e.id} className="rosterItem" onClick={() => { setSelectedId(e.id); setErrors([]); resetDist(); }} aria-pressed={on}
                      style={{ display: "block", width: "100%", textAlign: "left", cursor: "pointer",
                        background: on ? C.signalSoft : "transparent", border: "none", borderBottom: "1px solid " + C.lineSoft,
                        borderLeft: "3px solid " + (on ? C.signal : "transparent"), padding: "11px 13px" }}>
                      <div style={{ fontWeight: 600 }}>{e.name}</div>
                      {e.position && <div style={{ color: C.ink2, fontSize: 12, marginTop: 2 }}>{e.position}</div>}
                      <div style={{ color: C.muted, fontSize: 12.5, marginTop: 3 }}>{allocText(allocAt(e, transfers, today))}</div>
                    </button>
                  );
                })}
              </div>
            </aside>

            <section style={{ ...card, padding: 22 }}>
              {fromRequest && (
                <div role="status" style={{ margin: "0 0 16px", background: C.signalSoft, border: "1px solid #BFDBFE", borderRadius: 8, padding: "10px 14px", color: C.ink2, display: "flex", gap: 10, flexWrap: "wrap", alignItems: "baseline" }}>
                  <span>
                    Заповнено із заявки від <b>{fromRequest.requester || fromRequest.email}</b>, {fmtDT(fromRequest.submittedAt)}.
                    Перевірте й натисніть «Створити переведення» — заявка позначиться як оброблена.
                  </span>
                  <button className="link" style={{ marginLeft: "auto" }} onClick={() => { setFromRequest(null); resetDist(); setNote(""); setErrors([]); }}>скасувати</button>
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "space-between", gap: 14, flexWrap: "wrap", alignItems: "baseline" }}>
                <div>
                  <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 20, fontWeight: 600 }}>{employee?.name || "Оберіть співробітника"}</h2>
                  {employee?.position && <p style={{ margin: "3px 0 0", color: C.muted, fontSize: 13 }}>{employee.position}</p>}
                  <p style={{ margin: "4px 0 0", color: C.ink2 }}>Зараз: {allocText(currentAlloc)}</p>
                </div>
                {employee && <button className="ghost" onClick={() => setCardId(employee.id)}>Історія переведень</button>}
              </div>

              <div style={{ marginTop: 20, background: "#F8FAFC", border: "1px solid " + C.lineSoft, borderRadius: 8, padding: "20px 18px" }}>
                <div className="route" style={{ marginBottom: 10 }}>
                  <span style={{ ...label, margin: 0 }}>Зараз</span><span /><span style={{ ...label, margin: 0 }}>Після переведення</span>
                </div>
                <div className="route">
                  <div style={{ display: "grid", gap: 8 }}>
                    {currentAlloc.map((x, i) => (
                      <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 10, background: C.surface, border: "1px solid " + C.lineSoft, borderRadius: 8, padding: "11px 12px", minHeight: 42 }}>
                        <span>{x.project}</span><span className="num" style={{ color: C.muted }}>{round2(x.percent)}%</span>
                      </div>
                    ))}
                  </div>
                  <div className="spine">
                    <span className="num" style={{ position: "relative", background: "#F8FAFC", padding: "3px 8px", color: C.signal, fontWeight: 600, fontSize: 12.5, whiteSpace: "nowrap" }}>{fmt(effectiveDate)}</span>
                  </div>
                  <div style={{ display: "grid", gap: 8 }}>
                    {dist.map((r, i) => (
                      <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 92px 30px", gap: 6, alignItems: "center" }}>
                        <input type="text" list="projects" value={r.project} onChange={(ev) => setRow(i, { project: ev.target.value })}
                          placeholder="проєкт" aria-label={"Проєкт " + (i + 1)} style={{ minHeight: 42 }} />
                        <div style={{ position: "relative" }}>
                          <input type="number" className="num" min="0" max="100" value={r.percent}
                            onChange={(ev) => setRow(i, { percent: ev.target.value === "" ? "" : Number(ev.target.value) })}
                            aria-label={"Відсоток на проєкті " + (i + 1)} style={{ minHeight: 42, paddingRight: 26, textAlign: "right" }} />
                          <span style={{ position: "absolute", right: 9, top: 12, color: C.muted, pointerEvents: "none" }}>%</span>
                        </div>
                        {dist.length > 1 ? <button className="del" onClick={() => dropRow(i)} aria-label="Прибрати проєкт з розподілу">✕</button> : <span />}
                      </div>
                    ))}
                    <datalist id="projects">{activeProjects.map((p) => <option key={p} value={p} />)}</datalist>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 2 }}>
                      <button className="ghost" onClick={addRow}>+ Ще один проєкт</button>
                      {dist.length > 1 && <button className="ghost" onClick={evenOut}>Порівну</button>}
                      <span className="num" style={{ marginLeft: "auto", fontWeight: 600, color: total === 100 ? C.signal : C.stop }}>
                        {total === 100 ? "разом 100%" : "разом " + round2(total) + "% — лишилось " + round2(100 - total) + "%"}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 16, marginTop: 20 }}>
                <div>
                  <label style={label} htmlFor="eff">Дата переведення</label>
                  <input id="eff" type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />
                  {effectiveDate && effectiveDate < today && <p style={{ margin: "6px 0 0", fontSize: 12.5, color: C.warn }}>Дата в минулому — зарахується заднім числом.</p>}
                </div>
                <div>
                  <span style={label}>Тип</span>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button onClick={() => setTemporary(false)} aria-pressed={!temporary} style={{ ...chip(!temporary), flex: 1, padding: "9px 10px" }}>Постійне</button>
                    <button onClick={() => setTemporary(true)} aria-pressed={temporary} style={{ ...chip(temporary), flex: 1, padding: "9px 10px" }}>Тимчасове</button>
                  </div>
                </div>
                <div>
                  <label style={{ ...label, color: temporary ? C.muted : C.line }} htmlFor="ret">Дата повернення</label>
                  <input id="ret" type="date" value={returnDate} disabled={!temporary} onChange={(e) => setReturnDate(e.target.value)}
                    style={{ background: temporary ? C.surface : "#F1F4F9", color: temporary ? C.ink : C.muted }} />
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 16, marginTop: 16 }}>
                <div>
                  <span style={label}>Подає</span>
                  <div style={{ background: "#F1F4F9", border: "1px solid " + C.lineSoft, borderRadius: 8, padding: "9px 10px", color: C.ink2 }}>{user.name}</div>
                </div>
                <div>
                  <label style={label} htmlFor="reason">Підстава</label>
                  <input id="reason" type="text" list="reasons" value={reason} onChange={(e) => setReason(e.target.value)}
                    placeholder="оберіть зі списку або впишіть нову" />
                  <datalist id="reasons">{allReasons.map((r) => <option key={r} value={r} />)}</datalist>
                </div>
                <div>
                  <label style={label} htmlFor="note">Коментар</label>
                  <input id="note" type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="необов'язково" />
                </div>
              </div>

              {pending && (
                <p style={{ marginTop: 16, marginBottom: 0, background: C.warnSoft, border: "1px solid #FED7AA", borderRadius: 8, padding: "10px 12px", color: C.warn }}>
                  У {employee.name} вже є переведення на {fmt(pending.effectiveDate)} ({allocText(pending.to)}). Скасуйте його в журналі, якщо це заміна.
                </p>
              )}
              {errors.length > 0 && (
                <div role="alert" style={{ marginTop: 16, background: C.stopSoft, border: "1px solid #E2BCC6", borderRadius: 8, padding: "12px 14px", color: C.stop }}>
                  <strong style={{ display: "block", marginBottom: 6 }}>Перевірте форму</strong>
                  <ul style={{ margin: 0, paddingLeft: 18 }}>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
                </div>
              )}

              <div style={{ display: "flex", alignItems: "center", gap: 14, marginTop: 20, flexWrap: "wrap" }}>
                <button onClick={submit} style={{ cursor: "pointer", background: C.signal, color: "#fff", border: "none", borderRadius: 8, padding: "12px 22px", fontWeight: 600 }}>
                  Створити переведення
                </button>
                <span style={{ color: C.muted, fontSize: 12.5 }}>Запис піде в журнал за вашим ім'ям і в звіт за {monthLabel(monthKey(effectiveDate || today)).toLowerCase()}.</span>
              </div>
            </section>
          </div>
        )}

        {/* ── ЗАЯВКИ З GOOGLE ФОРМИ ── */}
        {tab === "req" && isAdmin && (() => {
          const done = requests.filter((r) => r.status !== "new").slice().sort((a, b) => (b.decidedAt || "").localeCompare(a.decidedAt || "")).slice(0, 30);
          const fresh = newRequests.slice().sort((a, b) => (a.submittedAt || "").localeCompare(b.submittedAt || ""));
          const reqCard = (r) => {
            const emp = employees.find((e) => e.id === r.employeeId) || employees.find((e) => e.name.trim().toLowerCase() === r.employee.trim().toLowerCase());
            const now = emp ? allocAt(emp, transfers, today) : [];
            return (
              <div key={r.id} style={{ borderTop: "1px solid " + C.lineSoft, padding: "16px 18px" }}>
                <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
                  <span style={{ fontWeight: 600, fontSize: 15 }}>{r.employee}</span>
                  {emp ? <span style={{ color: C.muted }}>{allocText(now)}</span> : <span style={{ color: C.stop, fontSize: 12.5 }}>немає в довіднику</span>}
                  <span style={{ color: C.line }}>→</span>
                  <span style={{ fontWeight: 600 }}>{allocText(r.alloc)}</span>
                  <span className="num" style={{ color: C.ink2 }}>з {fmt(r.effectiveDate)}</span>
                  {r.temporary && <span style={{ color: C.ink2, fontSize: 12.5 }}>тимчасово до {r.returnDate ? fmt(r.returnDate) : "?"}</span>}
                </div>
                <div style={{ color: C.muted, fontSize: 12.5, marginTop: 4 }}>
                  {r.reason || "підставу не вказано"} · подав(ла) {r.requester || "—"}{r.email ? " (" + r.email + ")" : ""}, {fmtDT(r.submittedAt)}
                </div>
                <div style={{ marginTop: 6, fontSize: 13, color: r.agreedWith ? C.ink2 : C.warn }}>
                  Погоджено з: {r.agreedWith ? <b>{r.agreedWith}</b> : "не вказано"}
                </div>
                {(r.approvals || []).some((a) => a.role === "give") && (
                  <div style={{ marginTop: 6, display: "flex", gap: 8, flexWrap: "wrap", fontSize: 12.5 }}>
                    {(r.approvals || []).filter((a) => a.role === "give").map((a) => {
                      const col = a.status === "approved" ? C.signal : a.status === "rejected" ? C.stop : C.warn;
                      const bg = a.status === "approved" ? C.signalSoft : a.status === "rejected" ? C.stopSoft : C.warnSoft;
                      return (
                        <span key={a.project} style={{ background: bg, color: col, borderRadius: 999, padding: "2px 9px", fontWeight: 600 }}>
                          {a.project} віддає: {a.status === "approved" ? "погоджено" : a.status === "rejected" ? "заперечення" : "чекає на " + (pmText(a.pm) || "PM")}{a.by ? " · " + a.by : ""}{a.comment && a.status === "rejected" ? " · «" + a.comment + "»" : ""}
                        </span>
                      );
                    })}
                  </div>
                )}
                {r.note && <p style={{ margin: "8px 0 0", color: C.ink2, whiteSpace: "pre-wrap" }}>{r.note}</p>}
                {r.status === "new" ? (
                  <div style={{ display: "flex", gap: 10, marginTop: 12, flexWrap: "wrap" }}>
                    <button style={{ ...addBtn, background: C.signal }} onClick={() => takeRequest(r)}>Створити переведення</button>
                    <button className="ghost" style={{ color: C.stop, borderColor: "#E2BCC6" }} onClick={() => rejectRequest(r)}>Відхилити</button>
                  </div>
                ) : (
                  <div style={{ marginTop: 10, fontSize: 12.5, color: C.ink2, display: "flex", gap: 10, flexWrap: "wrap", alignItems: "baseline" }}>
                    <span style={{ background: r.status === "done" ? C.signalSoft : C.stopSoft, color: r.status === "done" ? C.signal : C.stop, borderRadius: 999, padding: "2px 9px", fontWeight: 600 }}>
                      {r.status === "done" ? "створено переведення" : "відхилено"}
                    </span>
                    <span>{r.decidedBy}, {fmtDT(r.decidedAt)}{r.comment ? " · " + r.comment : ""}</span>
                    <button className="link" style={{ fontSize: 12.5 }} onClick={() => decideRequest(r, "new")}>повернути в нові</button>
                  </div>
                )}
              </div>
            );
          };
          return (
            <div style={{ display: "grid", gap: 20 }}>
              <section style={{ ...card, padding: "16px 18px" }}>
                <p style={{ margin: 0, color: C.ink2 }}>
                  Сюди потрапляють заявки з Google Форми. «Створити переведення» підставляє дані у форму нового переведення —
                  ви перевіряєте й зберігаєте, заявка позначається як оброблена. Заявки від PM спершу погоджує PM проєкту, з якого просять людину; його рішення переноситься в переведення. Заявки з Google Форми цього кроку не мають.
                </p>
                {!formReady && (
                  <p style={{ margin: "10px 0 0", background: C.warnSoft, border: "1px solid #FED7AA", borderRadius: 8, padding: "10px 12px", color: C.warn }}>
                    Форма ще не підключена: додайте у Vercel змінну FORM_SECRET (довгий випадковий рядок) і зробіть Redeploy.
                  </p>
                )}
              </section>
              {[{ k: "new", title: "Нові", items: fresh, empty: "Нових заявок немає." }, { k: "done", title: "Оброблені", items: done, empty: "Ще нічого не оброблено." }].map((b) => (
                <section key={b.k} style={{ ...card, overflow: "hidden" }}>
                  <div style={{ padding: "14px 18px" }}>
                    <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>{b.title} <span className="num" style={{ color: C.muted, fontWeight: 400 }}>{b.items.length}</span></h2>
                  </div>
                  {b.items.length ? b.items.map(reqCard) : <p style={{ padding: "0 18px 18px", margin: 0, color: C.muted }}>{b.empty}</p>}
                </section>
              ))}
            </div>
          );
        })()}

        {/* ── ЖУРНАЛ ── */}
        {tab === "journal" && (
          <div style={{ display: "grid", gap: 20 }}>
            <section style={{ ...card, overflow: "hidden" }}>
              <div style={{ padding: "16px 18px", borderBottom: "1px solid " + C.lineSoft, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <input type="text" value={journalQuery} onChange={(e) => setJournalQuery(e.target.value)}
                  placeholder="Пошук: ім'я, проєкт, People Partner" aria-label="Пошук у журналі" style={{ width: 260 }} />
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {[["all", "Усі"], ["planned", "Заплановані"], ["active", "Діють"], ["done", "Повернулись"], ["cancelled", "Скасовані"]].map(([k, l]) => (
                    <button key={k} onClick={() => setStatusFilter(k)} aria-pressed={statusFilter === k} style={chip(statusFilter === k)}>{l}</button>
                  ))}
                </div>
                <span style={{ color: C.muted, fontSize: 12.5 }}>
                  {isAdmin ? "Ви адміністратор: можете правити будь-який запис." : "Правити можна лише свої записи; видаляти — тільки адміністратор."}
                </span>
                <button onClick={exportJournal} disabled={!journal.length}
                  style={{ marginLeft: "auto", cursor: journal.length ? "pointer" : "not-allowed", padding: "8px 14px", borderRadius: 8, border: "1px solid " + C.line, background: C.surface, color: journal.length ? C.ink2 : C.muted }}>
                  Вивантажити Excel
                </button>
              </div>
              {journal.length === 0 ? (
                <p style={{ padding: "34px 18px", margin: 0, color: C.muted, textAlign: "center" }}>
                  {transfers.length === 0 ? "Переведень ще немає. Створіть перше на вкладці «Нове переведення»." : "За цим фільтром записів немає."}
                </p>
              ) : (
                <div style={{ overflowX: "auto" }}>
                  <table>
                    <thead><tr><th>Співробітник</th><th>Було</th><th>Стало</th><th>Дата</th><th>Повернення</th><th>Підстава</th><th>Подав</th><th>Статус</th><th>Погодження</th><th /></tr></thead>
                    <tbody>
                      {journal.slice().sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate)).map((t) => {
                        const st = statusOf(t, today);
                        return (
                          <tr key={t.id}>
                            <td style={{ minWidth: 150 }}><button className="link" style={{ fontWeight: 600, textAlign: "left" }} onClick={() => setCardId(t.employeeId)}>{nameOf(t)}</button></td>
                            <td style={{ color: C.muted, minWidth: 150 }}>{allocText(t.from)}</td>
                            <td style={{ fontWeight: 600, minWidth: 170 }}>{allocText(t.to)}</td>
                            <td className="num" style={{ whiteSpace: "nowrap" }}>{fmt(t.effectiveDate)}</td>
                            <td className="num" style={{ whiteSpace: "nowrap", color: t.temporary ? C.ink : C.muted }}>{t.temporary ? fmt(t.returnDate) : "постійне"}</td>
                            <td style={{ minWidth: 150 }}>{t.reason}{t.note && <div style={{ color: C.muted, fontSize: 12 }}>{t.note}</div>}</td>
                            <td style={{ minWidth: 130 }}>{t.partner}
                              <div style={{ color: C.muted, fontSize: 12 }}>{fmtDT(t.createdAt)}</div>
                              {t.editedBy && <div style={{ color: C.warn, fontSize: 12 }}>змінив(ла) {t.editedBy}, {fmtDT(t.editedAt)}</div>}
                            </td>
                            <td><span style={{ background: STATUS[st].bg, color: STATUS[st].fg, borderRadius: 999, padding: "3px 9px", fontSize: 12, fontWeight: 600, whiteSpace: "nowrap" }}>{STATUS[st].label}</span></td>
                            <td>
                              {(() => {
                                const ap = approvalState(t, settings.approvalMode);
                                const req = (t.approvals || []).filter((a) => isRequired(a, settings.approvalMode));
                                const ok = req.filter((a) => a.status === "approved").length;
                                return (
                                  <span style={{ background: APPROVAL[ap].bg, color: APPROVAL[ap].fg, borderRadius: 999, padding: "3px 9px", fontSize: 12, fontWeight: 600, whiteSpace: "nowrap" }}>
                                    {APPROVAL[ap].label}{req.length > 1 ? " " + ok + "/" + req.length : ""}
                                  </span>
                                );
                              })()}
                            </td>
                            <td style={{ whiteSpace: "nowrap", fontSize: 13 }}>
                              <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-start" }}>
                                {canCancel(t) && <button className="link" style={{ color: C.ink2 }} onClick={() => openEdit(t)}>Змінити</button>}
                                {canCancel(t)
                                  ? <button className="link" style={{ color: C.ink2 }} onClick={() => toggleCancel(t)}>{t.cancelled ? "Відновити" : "Скасувати"}</button>
                                  : <span style={{ color: C.muted, fontSize: 12.5 }} title={"Редагувати може " + t.partner + " або адміністратор"}>запис {t.partner}</span>}
                                {canDelete() && <button className="link" style={{ color: C.stop }} onClick={() => removeTransfer(t)}>Видалити</button>}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section style={{ ...card, padding: "16px 18px" }}>
              <button className="link" style={{ color: C.ink2, fontWeight: 600 }} onClick={() => setShowLog((v) => !v)} aria-expanded={showLog}>
                {showLog ? "Сховати журнал дій" : "Журнал дій People Partners (" + log.length + ")"}
              </button>
              {showLog && (log.length === 0
                ? <p style={{ color: C.muted, margin: "12px 0 0" }}>Дій ще не було. Тут з'являться створення, скасування й заливки списків із іменем того, хто це зробив.</p>
                : <div style={{ marginTop: 12, maxHeight: 320, overflowY: "auto" }}>
                    <table>
                      <thead><tr><th style={{ width: 140 }}>Коли</th><th style={{ width: 170 }}>Хто</th><th>Що зробив</th></tr></thead>
                      <tbody>{log.map((l) => (
                        <tr key={l.id}>
                          <td className="num" style={{ whiteSpace: "nowrap", color: C.muted }}>{fmtDT(l.at)}</td>
                          <td>{l.who}</td>
                          <td>{l.action}: {l.details}</td>
                        </tr>))}
                      </tbody>
                    </table>
                  </div>)}
            </section>
          </div>
        )}

        {/* ── ПОГОДЖЕННЯ ── */}
        {tab === "loans" && isAdmin && (
          <LoansAdmin token={tokenRef.current} onChanged={() => pullServer().catch(() => {})} setToast={setToast} />
        )}

        {tab === "recon" && isAdmin && (
          <ReconAdmin token={tokenRef.current} setToast={setToast} onApiError={onApiError} />
        )}

        {tab === "approve" && isAdmin && (() => {
          const mode = settings.approvalMode;
          const card2 = (t, onlyMine) => {
            const list = (t.approvals || []).filter((a) => !onlyMine || (a.status === "pending" && canDecide(a)));
            if (!list.length) return null;
            const st = statusOf(t, today);
            return (
              <div key={t.id} style={{ borderTop: "1px solid " + C.lineSoft, padding: "16px 18px" }}>
                <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
                  <button className="link" style={{ fontWeight: 600, color: C.ink, textDecoration: "none", fontSize: 15 }} onClick={() => setCardId(t.employeeId)}>{nameOf(t)}</button>
                  <span style={{ color: C.muted }}>{allocText(t.from)}</span>
                  <span style={{ color: C.line }}>→</span>
                  <span style={{ fontWeight: 600 }}>{allocText(t.to)}</span>
                  <span className="num" style={{ color: C.ink2 }}>з {fmt(t.effectiveDate)}</span>
                  <span style={{ background: STATUS[st].bg, color: STATUS[st].fg, borderRadius: 8, padding: "2px 7px", fontSize: 11.5, fontWeight: 600 }}>{STATUS[st].label}</span>
                </div>
                <div style={{ color: C.muted, fontSize: 12.5, marginTop: 4 }}>
                  {t.reason}{t.note ? " · " + t.note : ""} · подав(ла) {t.partner}, {fmtDT(t.createdAt)}
                  {t.effectiveDate <= today && <span style={{ color: C.warn }}> · вже діє {daysBetween(t.effectiveDate, today)} {plural(daysBetween(t.effectiveDate, today), "день", "дні", "днів")}</span>}
                </div>

                <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
                  {list.map((a) => {
                    const mine = canDecide(a), key = t.id + ":" + a.project;
                    return (
                      <div key={a.project} style={{ background: "#F8FAFC", border: "1px solid " + C.lineSoft, borderRadius: 8, padding: "10px 12px" }}>
                        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                          <span style={{ fontWeight: 600 }}>{a.project}</span>
                          <span style={{ color: C.muted, fontSize: 12.5 }}>
                            {a.role === "give" ? "віддає" : "приймає"} {round2(a.delta)}%
                            {!isRequired(a, mode) && " · до відома"}
                          </span>
                          <span style={{ color: C.muted, fontSize: 12.5 }}>PM: {pmText(a.pm) || "не призначений"}</span>
                          <span style={{ marginLeft: "auto", background: APPROVAL[a.status === "pending" ? "pending" : a.status === "approved" ? "approved" : "rejected"].bg,
                            color: APPROVAL[a.status === "pending" ? "pending" : a.status === "approved" ? "approved" : "rejected"].fg,
                            borderRadius: 999, padding: "2px 9px", fontSize: 12, fontWeight: 600 }}>
                            {a.status === "pending" ? "очікує" : a.status === "approved" ? "погодив(ла) " + a.by : "заперечив(ла) " + a.by}
                          </span>
                        </div>
                        {a.comment && <p style={{ margin: "6px 0 0", color: C.ink2, fontSize: 13 }}>{a.comment}</p>}
                        {a.status === "pending" && mine && (
                          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                            <input type="text" value={approveNote[key] || ""} onChange={(e) => setApproveNote((n) => ({ ...n, [key]: e.target.value }))}
                              placeholder="коментар (обов'язковий для заперечення)" aria-label="Коментар до рішення" style={{ flex: "1 1 220px", width: "auto" }} />
                            <button onClick={() => decide(t, a.project, true)} style={{ ...addBtn, background: C.signal }}>Погодити</button>
                            <button onClick={() => decide(t, a.project, false)} className="ghost" style={{ color: C.stop, borderColor: "#E2BCC6" }}>Заперечити</button>
                          </div>
                        )}
                        {a.status === "pending" && !mine && !a.pm && (
                          <p style={{ margin: "6px 0 0", color: C.warn, fontSize: 12.5 }}>Проєкту не призначений PM — зробіть це в довіднику, інакше нікому погоджувати.</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          };
          const blocks = [
            { key: "mine", title: "Чекають на ваше рішення", items: myPending, only: true,
              empty: "Нічого не чекає на вас. Ви бачите тут переведення тих проєктів, де ви PM." },
            { key: "obj", title: "Із запереченням", items: objected, only: false, empty: "Заперечень немає." },
            { key: "wait", title: "Ще не погоджені", items: awaiting.filter((t) => !myPending.includes(t)), only: false, empty: "Усе погоджено." },
          ];
          return (
            <div style={{ display: "grid", gap: 20 }}>
              <section style={{ ...card, padding: "16px 18px" }}>
                <p style={{ margin: 0, color: C.ink2 }}>
                  Переведення діють з дати незалежно від погодження — PM підтверджують уже доконане.
                  Обов'язкове слово {mode === "both" ? "обох сторін: хто віддає і хто приймає" : "того, хто віддає людину"}; змінити можна в довіднику, у налаштуваннях.
                </p>
              </section>
              {blocks.map((b) => (
                <section key={b.key} style={{ ...card, overflow: "hidden" }}>
                  <div style={{ padding: "14px 18px" }}>
                    <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>
                      {b.title} <span className="num" style={{ color: C.muted, fontWeight: 400 }}>{b.items.length}</span>
                    </h2>
                  </div>
                  {b.items.length === 0
                    ? <p style={{ padding: "0 18px 18px", margin: 0, color: C.muted }}>{b.empty}</p>
                    : b.items.slice().sort((x, y) => x.effectiveDate.localeCompare(y.effectiveDate)).map((t) => card2(t, b.only))}
                </section>
              ))}
            </div>
          );
        })()}

        {/* ── HR-МЕТРИКИ ── */}
        {tab === "hr" && isAdmin && (
          <HrMetrics employees={employees} transfers={transfers} teams={teams} today={today} onOpenCard={setCardId} onExport={downloadXlsx} />
        )}

        {/* ── ЗРІЗ НА ДАТУ ── */}
        {tab === "snap" && (() => {
          const q = snapQ.trim().toLowerCase();
          const shownNames = snapshot.names.filter((p) => !q || p.toLowerCase().includes(q) || (snapshot.byProject[p] || []).some((x) => x.name.toLowerCase().includes(q)));
          const changedNames = snapCmp ? shownNames.filter((p) => (snapshot.diff[p] || { rows: [] }).rows.length) : shownNames;
          const rowsOut = snapCmp ? changedNames : shownNames;
          const allOpen = rowsOut.length > 0 && rowsOut.every((p) => snapOpen[p]);
          const totalFte = snapshot.names.reduce((s2, p) => s2 + fteIn(snapshot.byProject[p] || []), 0);
          const kindLabel = { in: ["прийшов", C.signal], out: ["пішов", C.stop], chg: ["змінився", C.warn] };
          return (
          <div style={{ display: "grid", gap: 16 }}>
            <section style={{ ...card, padding: "16px 20px" }}>
              <div style={{ display: "flex", gap: 14, alignItems: "flex-end", flexWrap: "wrap" }}>
                <div style={{ width: 170 }}>
                  <label style={label} htmlFor="snap">Стан на дату</label>
                  <input id="snap" type="date" value={snapDate} onChange={(e) => setSnapDate(e.target.value)} />
                </div>
                <div style={{ width: 170 }}>
                  <label style={label} htmlFor="snapcmp">Порівняти з датою</label>
                  <input id="snapcmp" type="date" value={snapCmp} onChange={(e) => setSnapCmp(e.target.value)} />
                </div>
                <div style={{ display: "flex", gap: 6, paddingBottom: 2, flexWrap: "wrap" }}>
                  <button onClick={() => setSnapDate(today)} style={chip(snapDate === today)}>сьогодні</button>
                  <button onClick={() => setSnapDate(addMonths(today, 1))} style={chip(snapDate === addMonths(today, 1))}>+ місяць</button>
                  <button onClick={() => setSnapDate(addMonths(today, 3))} style={chip(snapDate === addMonths(today, 3))}>+ квартал</button>
                  {snapCmp
                    ? <button className="link" onClick={() => setSnapCmp("")}>прибрати порівняння</button>
                    : <button className="link" onClick={() => setSnapCmp(addMonths(snapDate, -1))}>з місяцем раніше</button>}
                </div>
                <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
                  <input type="text" value={snapQ} onChange={(e) => setSnapQ(e.target.value)} placeholder="Проєкт або ім'я" aria-label="Пошук у зрізі" style={{ width: 180 }} />
                  <button className="ghost" onClick={exportSnapshot}>Excel</button>
                </div>
              </div>
              <p style={{ margin: "12px 0 0", color: C.ink2, fontSize: 13.5 }}>
                <b>{fmt(snapDate)}</b>: {employees.length} {plural(employees.length, "людина", "людини", "людей")} · {snapshot.names.filter((p) => (snapshot.byProject[p] || []).length).length} {plural(snapshot.names.length, "проєкт", "проєкти", "проєктів")} · {round2(totalFte)} {plural(Math.round(totalFte), "ставка", "ставки", "ставок")}
                {snapshot.split > 0 && " · " + snapshot.split + " на кількох проєктах"}
                {snapshot.between > 0 && (snapDate > today ? " · до цієї дати спрацює переведень: " + snapshot.between : " · відтоді було переведень: " + snapshot.between)}
              </p>
              {snapCmp && <p style={{ margin: "4px 0 0", color: C.muted, fontSize: 12.5 }}>Показано лише проєкти, де щось змінилось між {fmt(snapCmp)} і {fmt(snapDate)}: {changedNames.length}.</p>}
            </section>

            <section style={{ ...card, overflow: "hidden" }}>
              <div style={{ overflowX: "auto" }}>
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: 32 }}>
                        <button className="link" aria-label={allOpen ? "Згорнути всі" : "Розгорнути всі"} style={{ textDecoration: "none" }}
                          onClick={() => setSnapOpen(Object.fromEntries(rowsOut.map((p) => [p, !allOpen])))}>{allOpen ? "▾" : "▸"}</button>
                      </th>
                      <th>Проєкт</th>
                      <th style={{ width: 90, textAlign: "right" }}>Людей</th>
                      <th style={{ width: 90, textAlign: "right" }}>Ставок</th>
                      {snapCmp && <th style={{ width: 110, textAlign: "right" }}>Зміна</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {rowsOut.length === 0 && (
                      <tr><td colSpan={snapCmp ? 5 : 4} style={{ padding: "28px 16px", textAlign: "center", color: C.muted }}>{snapCmp ? "Між цими датами змін немає." : "Нічого не знайдено."}</td></tr>
                    )}
                    {rowsOut.map((p) => {
                      const list = snapshot.byProject[p] || [], fte = fteIn(list), open = !!snapOpen[p], dd = snapshot.diff[p];
                      return (
                        <React.Fragment key={p}>
                          <tr onClick={() => setSnapOpen((o) => ({ ...o, [p]: !o[p] }))} style={{ cursor: "pointer" }}>
                            <td style={{ color: C.muted }}>{open ? "▾" : "▸"}</td>
                            <td style={{ fontWeight: 600 }}>{p}</td>
                            <td className="num" style={{ textAlign: "right" }}>{list.length}</td>
                            <td className="num" style={{ textAlign: "right" }}>{round2(fte)}</td>
                            {snapCmp && <td className="num" style={{ textAlign: "right", color: dd && dd.dFte > 0 ? C.signal : dd && dd.dFte < 0 ? C.stop : C.muted }}>
                              {dd && Math.abs(dd.dFte) > 0.001 ? (dd.dFte > 0 ? "+" : "") + round2(dd.dFte) : "—"}
                            </td>}
                          </tr>
                          {open && (
                            <tr>
                              <td />
                              <td colSpan={snapCmp ? 4 : 3} style={{ background: "#F8FAFC", padding: "6px 16px 12px" }}>
                                {snapCmp && dd && dd.rows.map((r) => (
                                  <div key={r.kind + r.id} style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "5px 0", fontSize: 13 }}>
                                    <span><button className="link" style={{ color: C.ink, textDecoration: "none" }} onClick={(ev) => { ev.stopPropagation(); setCardId(r.id); }}>{r.name}</button>{" "}
                                      <span style={{ color: kindLabel[r.kind][1], fontSize: 12 }}>{kindLabel[r.kind][0]}</span></span>
                                    <span className="num" style={{ color: kindLabel[r.kind][1] }}>{round2(r.from)}% → {round2(r.to)}%</span>
                                  </div>
                                ))}
                                {!snapCmp && list.map((x) => (
                                  <div key={x.id} style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "5px 0", fontSize: 13, borderTop: "1px solid " + C.lineSoft }}>
                                    <button className="link" style={{ color: C.ink, textDecoration: "none", textAlign: "left" }} onClick={(ev) => { ev.stopPropagation(); setCardId(x.id); }}>{x.name}</button>
                                    <span className="num" style={{ color: x.percent === 100 ? C.muted : C.signal, fontWeight: x.percent === 100 ? 400 : 600 }}>{round2(x.percent)}%</span>
                                  </div>
                                ))}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
          );
        })()}

        {/* ── КОМАНДИ І ТЕГИ ── */}
        {tab === "teams" && (
          <div style={{ display: "grid", gap: 20 }}>
            <section style={{ ...card, padding: "16px 20px" }}>
              <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>Табель розподілу</h2>
                <div style={{ display: "flex", gap: 6, alignItems: "center", marginLeft: 8 }}>
                  <button className="ghost" onClick={() => setPeriod((p) => shiftPeriod(p, -1))} aria-label="Попередній період">←</button>
                  <span className="num" style={{ fontWeight: 600, minWidth: 210, textAlign: "center" }}>{periodLabel(period)}</span>
                  <button className="ghost" onClick={() => setPeriod((p) => shiftPeriod(p, 1))} aria-label="Наступний період">→</button>
                </div>
                {pKey !== periodKey(periodOf(today).y, periodOf(today).m, periodOf(today).half) && (
                  <button className="link" onClick={() => setPeriod(periodOf(today))}>до поточного</button>
                )}
                <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
                  {teams.length > 1 && (
                    <button className="ghost" onClick={() => setOpenTeams(saveOpen(Object.fromEntries(teams.map((t) => [t.id, !teams.every((x) => openTeams[x.id])]))))}>
                      {teams.every((t) => openTeams[t.id]) ? "Згорнути всі" : "Розгорнути всі"}
                    </button>
                  )}
                  <button onClick={exportTags} style={{ cursor: "pointer", padding: "8px 14px", borderRadius: 8, border: "1px solid " + C.line, background: C.surface, color: C.ink2 }}>
                    Вивантажити теги
                  </button>
                </div>
              </div>
              <Info>
                Відсотки подають за 01–15 і 16–кінець місяця. Кожен період зберігається окремо, тож історія лишається.
                Можна вносити години (перемикач «% / години» у команді): відсоток проєкту — його частка від усіх годин людини.
                Тег кожної людини збирається з її рядка.
              </Info>
              {noCode.length > 0 && (
                <p style={{ margin: "12px 0 0", background: C.warnSoft, border: "1px solid #FED7AA", borderRadius: 8, padding: "10px 12px", color: C.warn }}>
                  Без коду {noCode.length} {plural(noCode.length, "проєкт", "проєкти", "проєктів")} — у тезі вони стануть «?».
                  {isAdmin ? <button className="link" style={{ marginLeft: 8, color: C.warn }} onClick={() => { setTab("lists"); setBook("proj"); }}>Задати коди</button> : " Коди задає адміністратор."}
                </p>
              )}
            </section>

            {teams.length === 0 && (
              <section style={{ ...card, padding: 30, textAlign: "center", color: C.muted }}>
                {isAdmin ? "Команд ще немає. Створюються в «Довідник → Налаштування»." : "За вами поки не закріплено жодної команди. Попросіть адміністратора вписати «" + user.name + "» у поле «Відповідальний за %»."}
              </section>
            )}

            {teams.map((t) => {
              const members = teamMembers(t.id), mine = canEditTeam(t), cols = teamColumns(t);
              const sub = (t.submitted || {})[pKey], locked = !mine || !!sub, inHours = unitOf(t) === "h";
              const free = employees.filter((e) => !e.teamId);
              const hist = showHistory === t.id;
              const open = openTeams[t.id] ?? teams.length === 1;
              const done = filledIn(t.id), all = members.length;
              return (
                <section key={t.id} style={{ ...card, overflow: "hidden" }}>
                  <div style={{ padding: "12px 20px", borderBottom: open ? "1px solid " + C.lineSoft : "none", display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
                    <button onClick={() => setOpenTeams(saveOpen({ ...openTeams, [t.id]: !open }))} aria-expanded={open}
                      aria-label={(open ? "Згорнути " : "Розгорнути ") + t.name}
                      style={{ display: "flex", alignItems: "center", gap: 10, flex: "1 1 280px", minWidth: 0, background: "none", border: 0, padding: 0, cursor: "pointer", textAlign: "left", color: C.ink, font: "inherit" }}>
                      <span aria-hidden style={{ color: C.muted, width: 12, fontSize: 12 }}>{open ? "▾" : "▸"}</span>
                      <h3 style={{ margin: 0, fontFamily: SERIF, fontSize: 16, fontWeight: 600 }}>{t.name}</h3>
                      <span style={{ color: C.muted, fontSize: 12.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{t.owner || "адміністратор"}</span>
                    </button>
                    {all > 0 && (
                      <span style={{ display: "flex", alignItems: "center", gap: 8 }} title={"Заповнено " + done + " з " + all}>
                        <span aria-hidden style={{ width: 64, height: 4, borderRadius: 2, background: "#E7ECF4", overflow: "hidden" }}>
                          <span style={{ display: "block", height: "100%", width: (all ? Math.round((done / all) * 100) : 0) + "%", background: done === all ? C.signal : C.warn }} />
                        </span>
                        <span className="num" style={{ fontSize: 12.5, color: done === all ? C.signal : C.muted }}>{done}/{all}</span>
                      </span>
                    )}
                    {sub && (
                      <span title={"Подав " + sub.by + ", " + fmtDT(sub.at)} style={{ background: C.signalSoft, color: C.signal, borderRadius: 999, padding: "2px 9px", fontSize: 12, fontWeight: 600 }}>
                        подано
                      </span>
                    )}
                    {open && (
                      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                        <div role="group" aria-label={"Одиниці табеля " + t.name} style={{ display: "flex" }}>
                          {[["pct", "%"], ["h", "год"]].map(([k, l]) => (
                            <button key={k} onClick={() => setUnits((u) => ({ ...u, [t.id]: k }))} aria-pressed={unitOf(t) === k}
                              style={{ cursor: "pointer", padding: "4px 12px", fontSize: 12.5, border: "1px solid " + (unitOf(t) === k ? C.ink2 : C.line),
                                background: unitOf(t) === k ? C.ink : C.surface, color: unitOf(t) === k ? "#fff" : C.ink2,
                                borderRadius: k === "pct" ? "3px 0 0 3px" : "0 3px 3px 0", marginLeft: k === "h" ? -1 : 0 }}>{l}</button>
                          ))}
                        </div>
                        <button className="link" style={{ fontSize: 12.5 }}
                          title="Лише проєкти, на яких у команди вже були відсотки, або всі активні проєкти"
                          onClick={() => setCompact((m) => ({ ...m, [t.id]: !(m[t.id] ?? true) }))}>
                          {(compact[t.id] ?? true) ? "всі проєкти" : "проєкти команди"}
                        </button>
                        <button className="link" style={{ fontSize: 12.5 }} onClick={() => setShowHistory(hist ? null : t.id)}>
                          {hist ? "сховати історію" : "історія"}
                        </button>
                      </div>
                    )}
                  </div>

                  {open && (<>
                  {sugg[t.id] && (() => {
                    const g = sugg[t.id];
                    const diffN = g.rows.filter((r) => r.state !== "same").length, pickN = g.rows.filter((r) => r.pick).length;
                    const txt = (a) => (a && a.length ? a.map((x) => x.project + " " + round2(x.percent) + "%").join(" + ") : "—");
                    return (
                      <div style={{ margin: "0 20px 14px", border: "1px solid " + C.line, borderRadius: 10, background: "#F8FAFC" }}>
                        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", padding: "10px 14px" }}>
                          <b>Пропозиція з годин · {periodLabel(period)}</b>
                          {g.loading ? <span style={{ color: C.muted }}>завантажуємо…</span> : (
                            <span style={{ color: C.muted, fontSize: 12.5 }}>{g.rows.length} {plural(g.rows.length, "людина", "людини", "людей")} з годинами, розбіжностей (понад {g.tol} п.п.): {diffN}{g.noHours ? " · без годин: " + g.noHours : ""}</span>
                          )}
                          <span style={{ marginLeft: "auto", display: "inline-flex", gap: 10 }}>
                            {!g.loading && <button style={addBtn} disabled={!pickN} onClick={() => applySuggest(t)}>Застосувати до {pickN}</button>}
                            <button className="link" onClick={() => setSugg((m) => { const n = { ...m }; delete n[t.id]; return n; })}>закрити</button>
                          </span>
                        </div>
                        {!g.loading && g.rows.length > 0 && (
                          <div style={{ overflowX: "auto" }}><table>
                            <thead><tr><th style={{ width: 34 }}></th><th>ПІБ</th><th>Зараз у табелі</th><th>З годин трекерів</th><th>Стан</th></tr></thead>
                            <tbody>{g.rows.map((r) => (
                              <tr key={r.id} style={r.pinned ? { background: C.warnSoft } : undefined}>
                                <td><input type="checkbox" checked={r.pick} aria-label={"Підставити для " + r.name} onChange={(e) => setSugg((m) => ({ ...m, [t.id]: { ...g, rows: g.rows.map((x) => (x.id === r.id ? { ...x, pick: e.target.checked } : x)) } }))} /></td>
                                <td>{r.name}</td>
                                <td>{txt(r.cur)}</td>
                                <td>{txt(r.sug)}<div style={{ color: C.muted, fontSize: 11.5 }}>{r.hours.map((h) => h.project + " " + round2(h.hours) + " год").join(" · ")}</div></td>
                                <td style={{ fontSize: 12.5 }}>{r.pinned ? <b style={{ color: C.warn }}>закріплений на одному проєкті, а години йдуть і на інші</b> : r.state === "new" ? <span style={{ color: C.signal }}>ще не заповнено</span> : r.state === "diff" ? <span style={{ color: C.warn }}>розбіжність {round2(r.diff)} п.п.</span> : <span style={{ color: "#15803D" }}>збігається</span>}</td>
                              </tr>))}</tbody>
                          </table></div>
                        )}
                        {!g.loading && !g.rows.length && <p style={{ margin: 0, padding: "0 14px 12px", color: C.muted, fontSize: 12.5 }}>Для людей цієї команди в завантажених годинах нічого немає.</p>}
                      </div>
                    );
                  })()}
                  {members.length === 0 ? (
                    <p style={{ padding: "18px 20px", margin: 0, color: C.muted }}>
                      {isAdmin ? "До команди ще нікого не прикріплено. Внизу є поле «Прикріпити людину» — у підказках ті, хто ще не в жодній команді." : "До команди ще нікого не прикріплено — людей додає адміністратор."}
                    </p>
                  ) : cols.length === 0 ? (
                    <p style={{ padding: "18px 20px", margin: 0, color: C.muted }}>
                      {orderedProjects.length === 0
                        ? "У довіднику ще немає жодного проєкту — колонки беруться звідти. "
                        : "У цьому періоді ще нічого не заповнено. "}
                      {isAdmin && <button className="link" onClick={() => { setTab("lists"); setBook("proj"); }}>Відкрити довідник проєктів</button>}
                    </p>
                  ) : (
                    <div style={{ overflowX: "auto" }}>
                      <table>
                        <thead>
                          <tr>
                            <th style={{ minWidth: 200, position: "sticky", left: 0, background: C.surface }}>ПІБ</th>
                            {cols.map((c) => (
                              <th key={c} style={{ minWidth: 92, textAlign: "center" }}>
                                <div>{c}</div>
                                <div className="num" style={{ fontWeight: 400, color: codes[c] ? C.muted : C.stop }}>{codes[c] || "без коду"}</div>
                              </th>
                            ))}
                            <th style={{ minWidth: 80, textAlign: "center" }}>Разом</th>
                            <th style={{ minWidth: 200 }}>Тег</th>
                            {members.some((x) => x.overtimeOk) && <th style={{ minWidth: 96, textAlign: "center", background: "#FEF3C7" }} title="Години понад норму. Їх побачить бухгалтер у відомості ЗП.">Овертайм, год</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {members.map((e) => {
                            const tot = rowTotal(e.id), a = personAlloc(e), tg = tagOf(a, codes);
                            const mv = movesIn(e, transfers, periodStart(period), periodEnd(period));
                            const want = mv.length ? blendAlloc(e, transfers, periodStart(period), periodEnd(period)) : [];
                            const off = mv.length && allocSig(a) !== allocSig(want);
                            const ro = locked || partRO(e.id);
                            return (
                              <tr key={e.id}>
                                <td style={{ position: "sticky", left: 0, background: C.surface }}>
                                  <button className="link" style={{ color: C.ink, textDecoration: "none", fontWeight: 600 }} onClick={() => setCardId(e.id)}>{e.name}</button>
                                  {e.position && <div style={{ color: C.muted, fontSize: 11.5 }}>{e.position}</div>}
                                  {e.partTime && <div style={{ color: C.plan, fontSize: 11.5 }}>{partRO(e.id) ? "парттайм · вноситься в періоді 16–кінець місяця, на весь місяць" : "парттайм · одне подання на весь місяць"}</div>}
                                  {off && (
                                    <div style={{ color: C.plan, fontSize: 11.5, marginTop: 2 }}>
                                      переведення з {mv.map((t) => fmt(t.effectiveDate > periodStart(period) ? t.effectiveDate : t.returnDate).slice(0, 5)).join(", ")}: {tagOf(want, codes)}
                                      {!ro && <button className="link" style={{ marginLeft: 6, fontSize: 11.5 }} onClick={() => applyMoves(e.id, want)}>підставити</button>}
                                    </div>
                                  )}
                                </td>
                                {cols.map((c) => (
                                  <td key={c} style={{ padding: 4 }}>
                                    {inHours ? (
                                      <>
                                        <input type="number" className="num" min="0" max={MAX_HOURS} step="0.5" value={hoursValue(e.id, c)} disabled={ro}
                                          onChange={(ev) => setHoursCell(e.id, c, ev.target.value)} aria-label={e.name + ", " + c + ", годин"}
                                          style={{ textAlign: "center", padding: "7px 4px", background: ro ? "#F8FAFC" : C.surface,
                                            border: "1px solid " + (hoursValue(e.id, c) !== "" ? C.line : C.lineSoft) }} />
                                        <div className="num" style={{ textAlign: "center", fontSize: 11, color: C.muted, minHeight: 14 }}>{cellValue(e.id, c) !== "" ? cellValue(e.id, c) + "%" : ""}</div>
                                      </>
                                    ) : (
                                      <input type="number" className="num" min="0" max="100" value={cellValue(e.id, c)} disabled={ro}
                                        onChange={(ev) => setCell(e.id, c, ev.target.value)} aria-label={e.name + ", " + c}
                                        style={{ textAlign: "center", padding: "7px 4px", background: ro ? "#F8FAFC" : C.surface,
                                          border: "1px solid " + (cellValue(e.id, c) ? C.line : C.lineSoft) }} />
                                    )}
                                  </td>
                                ))}
                                <td className="num" style={{ textAlign: "center", fontWeight: 600, color: tot === 100 ? C.signal : tot === 0 ? C.muted : C.stop }}>
                                  {inHours && hoursIn(e.id).length > 0 && <div style={{ fontWeight: 400, color: C.ink2 }}>{round2(hoursTotal(hoursIn(e.id)))} год</div>}
                                  {tot ? round2(tot) + "%" : "—"}
                                  {inHours && tot > 0 && !hasHours(entryOf(e.id, pKey)) && <div style={{ fontWeight: 400, fontSize: 11, color: C.warn }}>внесено у %</div>}
                                </td>
                                <td className="num" style={{ fontWeight: 600, color: tg ? C.ink : C.muted, wordBreak: "break-all", fontSize: 12.5 }}>{tg || "—"}</td>
                                {members.some((x) => x.overtimeOk) && (
                                  <td style={{ padding: 4, background: overtimeValue(e.id) !== "" ? "#FEF3C7" : undefined }}>
                                    {e.overtimeOk
                                      ? <input type="number" className="num" min="0" max={MAX_OVERTIME} step="0.5" value={overtimeValue(e.id)} disabled={ro}
                                          onChange={(ev) => setOvertimeCell(e.id, ev.target.value)} aria-label={e.name + ", овертайм, годин"}
                                          style={{ textAlign: "center", padding: "7px 4px", background: ro ? "#F8FAFC" : C.surface }} />
                                      : <div style={{ textAlign: "center", color: C.lineSoft }}>—</div>}
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                          <tr>
                            <td style={{ position: "sticky", left: 0, background: "#F8FAFC", color: C.muted, fontWeight: 600 }}>Разом по продукту</td>
                            {cols.map((c) => (
                              <td key={c} className="num" style={{ textAlign: "center", background: "#F8FAFC", color: C.ink2 }}>{inHours
                                ? round2(members.reduce((a, e) => a + (Number(hoursValue(e.id, c)) || 0), 0)) + " год"
                                : colTotal(t.id, c) || "—"}</td>
                            ))}
                            <td colSpan={members.some((x) => x.overtimeOk) ? 3 : 2} style={{ background: "#F8FAFC" }} />
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  )}

                  {mine && (
                    <div style={{ display: "flex", gap: 10, padding: "14px 20px", borderTop: "1px solid " + C.lineSoft, flexWrap: "wrap", alignItems: "center" }}>
                      {!sub ? (
                        <>
                          <button className="ghost" onClick={() => copyPrevPeriod(t)}>Перенести з попереднього періоду</button>
                          <button className="ghost" onClick={() => openSuggest(t)} title="Відсотки з годин трекерів за цей період: спершу покаже різницю з тим, що вже внесено">Запропонувати з годин</button>
                          {members.length > 0 && <button style={addBtn} onClick={() => submitPeriod(t)}>Подати період</button>}
                        </>
                      ) : (
                        <span style={{ color: C.muted, fontSize: 12.5 }}>
                          Період закритий. {isAdmin ? "" : "Відкрити може адміністратор."}
                          {isAdmin && <button className="link" style={{ marginLeft: 8 }} onClick={() => reopenPeriod(t)}>Відкрити знову</button>}
                        </span>
                      )}
                      {isAdmin && (
                        <>
                          <input type="text" list={"free-" + t.id} value={addMember[t.id] || ""} placeholder="Прикріпити людину"
                            aria-label={"Додати людину до " + t.name} style={{ flex: "1 1 200px", width: "auto", marginLeft: "auto" }}
                            onChange={(e) => setAddMember((m) => ({ ...m, [t.id]: e.target.value }))} />
                          <datalist id={"free-" + t.id}>{free.map((e) => <option key={e.id} value={e.name}>{e.position}</option>)}</datalist>
                          <button className="ghost" onClick={() => {
                            const f = free.find((x) => x.name === (addMember[t.id] || "").trim());
                            if (!f) return setToast("Оберіть людину зі списку — там ті, хто ще не в команді.");
                            joinTeam(f.id, t.id); setAddMember((m) => ({ ...m, [t.id]: "" }));
                          }}>Прикріпити</button>
                        </>
                      )}
                    </div>
                  )}

                  {hist && (
                    <div style={{ padding: "14px 20px", borderTop: "1px solid " + C.lineSoft, background: "#F7F9FC" }}>
                      <table>
                        <thead><tr><th>Період</th><th style={{ width: 130 }}>Заповнено</th><th style={{ width: 220 }}>Подано</th><th style={{ width: 90 }} /></tr></thead>
                        <tbody>
                          {Array.from({ length: 12 }, (_, i) => shiftPeriod(periodOf(today), -i)).map((pp) => {
                            const k = periodKey(pp.y, pp.m, pp.half);
                            const filled = teamMembers(t.id).filter((e) => allocIn(e.id, k).length).length;
                            const sb = (t.submitted || {})[k];
                            if (!filled && !sb) return null;
                            return (
                              <tr key={k}>
                                <td style={{ fontWeight: k === pKey ? 600 : 400 }}>{periodLabel(pp)}</td>
                                <td className="num">{filled} з {teamMembers(t.id).length}</td>
                                <td style={{ color: sb ? C.ink2 : C.muted, fontSize: 12.5 }}>{sb ? sb.by + ", " + fmtDT(sb.at) : "не подано"}</td>
                                <td>{k !== pKey && <button className="link" onClick={() => setPeriod(pp)}>відкрити</button>}</td>
                              </tr>
                            );
                          })}
                          {!teamMembers(t.id).some((e) => entries.some((x) => x.employeeId === e.id)) && (
                            <tr><td colSpan={4} style={{ color: C.muted }}>Історії ще немає — це перший період.</td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}
                  </>)}
                </section>
              );
            })}
          </div>
        )}

        {/* ── МІСЯЦЬ ДЛЯ ФІН. ОБЛІКУ ── */}
        {tab === "pay" && (isAdmin || isAcc) && (
          <PayDesk employees={employees} setEmployees={setEmployees} fpv={fpv} setFpv={setFpv}
            settings={settings} setSettings={setSettings} codes={codes} codeList={CODES}
            spanCalculator={paySpanCalc} toParts={payParts} overtimeOf={payOvertime} token={tokenRef.current}
            setToast={setToast} pushLog={pushLog} stamp={nowISO} today={today} openCard={isAdmin || isAcc ? setCardId : null} userName={user.name}
            onOpenBook={(b) => { setTab("lists"); setBook(b); }} />
        )}

        {tab === "fin" && isAdmin && (
          <div style={{ display: "grid", gap: 20 }}>
            <section style={{ ...card, padding: "16px 20px" }}>
              <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ fontWeight: 600, color: C.ink2 }}>Місяць</span>
                <div style={{ display: "flex", gap: 6, alignItems: "center", marginLeft: 8 }}>
                  <button className="ghost" onClick={() => setFinMonth((m) => stepMonth(m, -1))} aria-label="Попередній місяць">←</button>
                  <span className="num" style={{ fontWeight: 600, minWidth: 150, textAlign: "center" }}>{finLabel(finMonth)}</span>
                  <button className="ghost" onClick={() => setFinMonth((m) => stepMonth(m, 1))} aria-label="Наступний місяць">→</button>
                </div>
                {finClosed && (
                  <span title={"Закрив " + finClose.by + ", " + fmtDT(finClose.at) + (finClose.force ? ". Виняток: " + finClose.force : "")}
                    style={{ background: C.signalSoft, color: C.signal, borderRadius: 999, padding: "2px 9px", fontSize: 12, fontWeight: 600 }}>
                    закрито{finClose.force ? " · виняток" : ""}
                  </span>
                )}
                <input type="text" value={finQuery} onChange={(e) => setFinQuery(e.target.value)} placeholder="Пошук за прізвищем"
                  aria-label="Пошук за прізвищем" style={{ width: 220, marginLeft: "auto" }} />
                <select value={finTeam} onChange={(e) => setFinTeam(e.target.value)} aria-label="Команда" style={{ width: "auto" }}>
                  <option value="all">Усі команди</option>
                  {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  <option value="">Без табеля</option>
                </select>
                {isAdmin && !finClosed && (
                  <input ref={repRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: "none" }} aria-label="Файл звіту годин"
                    onChange={(ev) => { const f = ev.target.files && ev.target.files[0]; if (f) readReport(f); ev.target.value = ""; }} />
                )}
                <div style={{ position: "relative" }}>
                  <button className="ghost" aria-haspopup="menu" aria-expanded={finMenu} onClick={() => setFinMenu((v) => !v)}>Дії ▾</button>
                  {finMenu && (
                    <>
                      <div onClick={() => setFinMenu(false)} style={{ position: "fixed", inset: 0, zIndex: 9 }} />
                      <div role="menu" style={{ ...card, position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 10, padding: 6, minWidth: 260, display: "grid", gap: 2 }}>
                        {[
                          { l: "Теги для ЗП" + (finPicked.length ? " (" + finPicked.length + ")" : ""), off: !finPicked.length, t: "Обрані рядки у форматі аркуша «Фіксовані теги» таблиці зарплат", go: exportZp },
                          ...(isAdmin && !finClosed ? [{ l: "Завантажити звіт годин", off: false, t: "Місячний звіт годин з таск-менеджера (.xlsx або .csv)", go: () => repRef.current && repRef.current.click() }] : []),
                          ...(zpReady ? [{ l: zpBusy ? "Надсилаю…" : "У Google Таблицю" + (finPicked.length ? " (" + finPicked.length + ")" : ""), off: !finPicked.length || zpBusy, t: "Оновити рядки обраних людей в аркуші «Фіксовані теги» Google Таблиці", go: sendZp }] : []),
                          { l: "Звіт в Excel", off: false, t: "", go: exportFin },
                        ].map((it) => (
                          <button key={it.l} role="menuitem" disabled={it.off} title={it.t} onClick={() => { setFinMenu(false); it.go(); }}
                            style={{ textAlign: "left", padding: "8px 12px", border: 0, borderRadius: 6, background: "none", font: "inherit", cursor: it.off ? "default" : "pointer", color: it.off ? C.muted : C.ink2 }}>
                            {it.l}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 12 }}>
                <span style={{ color: C.ink2, fontSize: 13, fontWeight: 600 }}>Теги за:</span>
                <select value={tagRange.mode} aria-label="Проміжок для тегів" style={{ width: "auto" }}
                  onChange={(ev) => {
                    const mode = ev.target.value;
                    setTagRange((t) => ({ mode,
                      from: t.from || finKey + "-01", to: t.to || lastDayISO(finMonth.y, finMonth.m) }));
                  }}>
                  <option value="month">{finLabel(finMonth)} · весь місяць</option>
                  <option value="h1">01–15</option>
                  <option value="h2">16–{finDays}</option>
                  <option value="custom">свої дати…</option>
                </select>
                {tagRange.mode === "custom" && (
                  <>
                    <input type="date" value={tagRange.from} aria-label="Початок проміжку" style={{ width: "auto" }}
                      onChange={(ev) => setTagRange((t) => ({ ...t, from: ev.target.value }))} />
                    <span style={{ color: C.muted }}>—</span>
                    <input type="date" value={tagRange.to} aria-label="Кінець проміжку" style={{ width: "auto" }}
                      onChange={(ev) => setTagRange((t) => ({ ...t, to: ev.target.value }))} />
                    <button className="link" onClick={() => setTagRange((t) => ({ ...t, from: finKey + "-01", to: lastDayISO(finMonth.y, finMonth.m) }))}>
                      увесь {finLabel(finMonth).toLowerCase()}
                    </button>
                  </>
                )}
                {tagOn && (
                  <span style={{ fontSize: 12.5, color: tagSpanBad ? C.stop : C.plan }}>
                    {tagSpanBad ? "початок має бути не пізніше кінця, проміжок — не довше року"
                      : "«Теги для ЗП» і «У Google Таблицю» передадуть теги за " + tagSpanLabel + " (" + (daysBetween(tagSpan.from, tagSpan.to) + 1) + " дн.) — див. стовпчик «Тег за період»"}
                  </span>
                )}
              </div>
              <Info>
                Дві половини зводяться пропорційно дням: 01–15 × 15/{finDays} + 16–{finDays} × {finDays - 15}/{finDays}, округлено до цілих.
                Якщо одну половину не заповнено, береться інша. Клітинку можна змінити вручну — вона підсвітиться, розрахунок видно в підказці. Галочками можна позначити людей і вивантажити їхні теги для таблиці зарплат.
                Показано всіх, хто є в табелі, і людей зі змінами за переведеннями в цьому місяці. Хто не в табелі — рахується за переведеннями: переведення з середини місяця дає частку пропорційно дням.
                Теги для ЗП можна взяти не за місяць, а за проміжок: кожен день важить однаково, дні беруться з тієї половини табеля, куди потрапляють;
                повний місяць усередині проміжку — таким, як його показує фін. облік (з коригуваннями).
              </Info>
              {repCount > 0 && (
                <p style={{ margin: "12px 0 0", background: C.signalSoft, border: "1px solid #BFDBFE", borderRadius: 8, padding: "10px 12px", color: C.signal }}>
                  Цифри {repCount} {plural(repCount, "людини", "людей", "людей")} взято зі звіту годин
                  {repRec && repRec.file ? " («" + repRec.file + "»)" : ""}{repRec && repRec.updatedBy ? ", завантажив " + repRec.updatedBy : ""}.
                  {isAdmin && !finClosed && <> <button className="link" style={{ color: C.signal }} onClick={dropReport}>прибрати звіт</button></>}
                </p>
              )}
              {!finClosed && finOpen.length > 0 && (
                <div style={{ margin: "12px 0 0", background: C.warnSoft, border: "1px solid #FED7AA", borderRadius: 8, padding: "8px 12px", color: C.warn }}>
                  Не всі періоди подано: {finOpen.length} {plural(finOpen.length, "команда", "команди", "команд")}
                  <Info title="які саме">{finOpen.map((t) => t.name + " (" + [!t.h1 && "01–15", !t.h2 && "16–" + finDays].filter(Boolean).join(", ") + ")").join("; ")}.</Info>
                </div>
              )}
              {finClosed && finDrift > 0 && (
                <p style={{ margin: "12px 0 0", background: C.warnSoft, border: "1px solid #FED7AA", borderRadius: 8, padding: "10px 12px", color: C.warn }}>
                  Після закриття табель змінився в {finDrift} {plural(finDrift, "людини", "людей", "людей")}. У звіті лишаються зафіксовані цифри;
                  щоб перерахувати, відкрийте місяць знову.
                </p>
              )}
              {zpReport && zpReport.fk === finKey && (() => {
                const n = zpReport.missing.length + zpReport.other.length + zpReport.unknown;
                const ok = n === 0;
                return (
                  <div style={{ margin: "12px 0 0", background: ok ? C.signalSoft : C.warnSoft, border: "1px solid " + (ok ? "#B9DCE0" : "#E6CFA6"),
                    borderRadius: 8, padding: "10px 12px", color: ok ? C.signal : C.warn }}>
                    <div style={{ display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
                      <strong>
                        Google Таблиця · {zpReport.month}: передано {zpReport.done} з {zpReport.total}
                        {ok ? " — усіх передано." : " · не передано: " + n}
                      </strong>
                      <span style={{ fontSize: 12 }}>{fmtDT(zpReport.at)}</span>
                      <span style={{ marginLeft: "auto", display: "flex", gap: 12 }}>
                        {zpReport.missing.length > 0 && (
                          <button className="link" style={{ color: "inherit" }}
                            title="Залишити галочки лише на тих, кого не передано, щоб надіслати ще раз"
                            onClick={() => setFinPick(Object.fromEntries(zpReport.missing.map((m) => [m.id, true])))}>
                            позначити лише їх
                          </button>
                        )}
                        {!ok && (
                          <button className="link" style={{ color: "inherit" }}
                            onClick={() => {
                              const t = [...zpReport.missing.map((m) => m.name + " — " + m.reason), ...zpReport.other].join("\n");
                              try { navigator.clipboard.writeText(t); setToast("Список скопійовано."); } catch (e) { setToast("Не вдалося скопіювати."); }
                            }}>
                            копіювати список
                          </button>
                        )}
                        <button className="link" style={{ color: "inherit" }} onClick={() => setZpReport(null)}>закрити</button>
                      </span>
                    </div>
                    {!ok && (
                      <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 13 }}>
                        {zpReport.missing.map((m) => (
                          <li key={m.id}>
                            <button className="link" style={{ color: "inherit", fontWeight: 600, textDecoration: "none" }} onClick={() => setCardId(m.id)}>{m.name}</button>
                            {m.team ? <span style={{ opacity: 0.8 }}> · {m.team}</span> : null} — {m.reason}
                          </li>
                        ))}
                        {zpReport.other.map((p, i) => <li key={"o" + i}>{p}</li>)}
                        {zpReport.unknown > 0 && (
                          <li>ще {zpReport.unknown} — таблиця не оновила ці рядки, але не назвала, кого саме. Перевірте аркуш «Фіксовані теги».</li>
                        )}
                      </ul>
                    )}
                  </div>
                );
              })()}
            </section>

            {repFile && repMatch && (
              <section style={{ ...card, padding: "16px 20px" }}>
                <div style={{ display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
                  <h3 style={{ margin: 0, fontFamily: SERIF, fontSize: 16, fontWeight: 600 }}>Звіт годин: «{repFile.name}»</h3>
                  <span style={{ color: C.muted, fontSize: 12.5 }}>
                    у файлі {repMatch.people.length} {plural(repMatch.people.length, "людина", "людини", "людей")} ·
                    зіставлено {repMatch.ready} · цифри ляжуть у {finLabel(finMonth)}
                  </span>
                </div>
                {repMatch.ask.length > 0 && (
                  <div style={{ marginTop: 12 }}>
                    <p style={{ margin: "0 0 6px", color: C.warn, fontSize: 12.5 }}>
                      Невідомі проєкти зі звіту — оберіть, чому вони відповідають. Без вибору ці години не врахуються.
                    </p>
                    <div style={{ display: "grid", gap: 6 }}>
                      {repMatch.ask.map((name) => (
                        <div key={name} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                          <span style={{ minWidth: 240, fontSize: 12.5 }}>{name}</span>
                          <select value={repPick.p[name] || ""} aria-label={"Проєкт для " + name} style={{ width: 260 }}
                            onChange={(ev) => setRepPick((m) => ({ ...m, p: { ...m.p, [name]: ev.target.value } }))}>
                            <option value="">— пропустити —</option>
                            {orderedProjects.map((pr) => <option key={pr} value={pr}>{pr}</option>)}
                          </select>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {repMatch.lost.length > 0 && (
                  <div style={{ marginTop: 12 }}>
                    <p style={{ margin: "0 0 6px", color: C.warn, fontSize: 12.5 }}>
                      Не впізнали людей за іменем — оберіть зі списку або лишіть порожнім, тоді їхні рядки пропустимо.
                    </p>
                    <div style={{ display: "grid", gap: 6 }}>
                      {repMatch.lost.map((person) => (
                        <div key={person} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                          <span style={{ minWidth: 240, fontSize: 12.5 }}>{person}</span>
                          <select value={repPick.e[person] || ""} aria-label={"Співробітник для " + person} style={{ width: 260 }}
                            onChange={(ev) => setRepPick((m) => ({ ...m, e: { ...m.e, [person]: ev.target.value } }))}>
                            <option value="">— пропустити —</option>
                            {employees.slice().sort((a, b) => a.name.localeCompare(b.name, "uk")).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                          </select>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <div style={{ display: "flex", gap: 10, marginTop: 14, flexWrap: "wrap" }}>
                  <button style={addBtn} onClick={applyReport}>Записати в {finLabel(finMonth)}</button>
                  <button className="ghost" onClick={() => { setRepFile(null); setRepPick({ p: {}, e: {} }); }}>Скасувати</button>
                  <span style={{ color: C.muted, fontSize: 12.5, alignSelf: "center" }}>
                    Ручні коригування лишаться зверху звіту; табель і переведення підуть на другий план.
                  </span>
                </div>
              </section>
            )}

            <section style={{ ...card, overflow: "hidden" }}>
              {finShown.length === 0 ? (
                <p style={{ padding: "18px 20px", margin: 0, color: C.muted }}>
                  {finQ ? "Нікого не знайдено за «" + finQuery.trim() + "»."
                    : finRows.length === 0 ? "За " + finLabel(finMonth) + " немає ні табеля, ні змін за переведеннями."
                    : "У цій команді за " + finLabel(finMonth) + " нікого немає."}
                </p>
              ) : (
                <div style={{ overflowX: "auto" }}>
                  <table>
                    <thead>
                      <tr>
                        <th style={{ width: 34, textAlign: "center" }}>
                          <input type="checkbox" aria-label="Позначити всіх" style={{ width: "auto", cursor: "pointer" }}
                            checked={finShown.length > 0 && finPicked.length === finShown.length}
                            onChange={(ev) => setFinPick(ev.target.checked ? Object.fromEntries(finShown.map((r) => [r.id, true])) : {})} />
                        </th>
                        <th style={{ minWidth: 200, position: "sticky", left: 0, background: C.surface }}>ПІБ</th>
                        <th style={{ minWidth: 140 }}>01–15</th>
                        <th style={{ minWidth: 140 }}>16–{finDays}</th>
                        {finCols.map((c) => (
                          <th key={c} style={{ minWidth: 84, textAlign: "center" }}>
                            <div>{c}</div>
                            <div className="num" style={{ fontWeight: 400, color: codes[c] ? C.muted : C.stop }}>{codes[c] || "без коду"}</div>
                          </th>
                        ))}
                        <th style={{ minWidth: 70, textAlign: "center" }}>Разом</th>
                        <th style={{ minWidth: 190 }}>Тег за місяць</th>
                        {tagOn && <th style={{ minWidth: 190, color: C.plan }}>Тег за період<div className="num" style={{ fontWeight: 400, fontSize: 11.5 }}>{tagSpanLabel}</div></th>}
                        <th style={{ minWidth: 180 }}>Примітка</th>
                      </tr>
                    </thead>
                    <tbody>
                      {finShown.map((r) => {
                        const val = (list, c) => { const x = (list || []).find((y) => y.project === c); return x ? x.percent : ""; };
                        return (
                          <tr key={r.id}>
                            <td style={{ textAlign: "center" }}>
                              <input type="checkbox" aria-label={"Позначити " + r.name} style={{ width: "auto", cursor: "pointer" }}
                                checked={!!finPick[r.id]} onChange={(ev) => setFinPick((m) => ({ ...m, [r.id]: ev.target.checked }))} />
                            </td>
                            <td style={{ position: "sticky", left: 0, background: C.surface }}>
                              <button className="link" style={{ color: C.ink, textDecoration: "none", fontWeight: 600 }} onClick={() => setCardId(r.id)}>{r.name}</button>
                              <div style={{ color: C.muted, fontSize: 11.5 }}>{r.team || "без команди"}</div>
                              {r.miss && <div style={{ color: r.source === "табель" ? C.warn : C.muted, fontSize: 11.5 }}>{r.miss}</div>}
                              {r.expect && <div style={{ color: C.plan, fontSize: 11.5 }} title={"Переведення: " + (r.moves || []).map(fmt).join(", ")}>за переведеннями: {r.expect}</div>}
                              {r.drift && <div style={{ color: C.warn, fontSize: 11.5 }}>табель змінено після закриття</div>}
                              {zpMissIds.has(r.id) && <div style={{ color: C.warn, fontSize: 11.5, fontWeight: 600 }}>не передано в Google Таблицю</div>}
                            </td>
                            <td className="num" style={{ fontSize: 12, color: r.t1 ? C.ink2 : C.muted, wordBreak: "break-all" }}>{r.t1 || "—"}</td>
                            <td className="num" style={{ fontSize: 12, color: r.t2 ? C.ink2 : C.muted, wordBreak: "break-all" }}>{r.t2 || "—"}</td>
                            {finCols.map((c) => {
                              const v = val(r.alloc, c), cv = val(r.calc, c), changed = r.manual && String(v) !== String(cv);
                              return (
                                <td key={c} style={{ padding: 4 }}>
                                  <input type="number" className="num" min="0" max="100" value={v} disabled={finClosed}
                                    title={changed ? "за розрахунком: " + (cv === "" ? 0 : cv) : undefined}
                                    onChange={(ev) => setFinCell(r, c, ev.target.value)} aria-label={r.name + ", " + c + ", за місяць"}
                                    style={{ textAlign: "center", padding: "7px 4px",
                                      background: changed ? C.warnSoft : finClosed ? "#F8FAFC" : C.surface,
                                      border: "1px solid " + (changed ? "#E6CFA6" : v !== "" ? C.line : C.lineSoft) }} />
                                </td>
                              );
                            })}
                            <td className="num" style={{ textAlign: "center", fontWeight: 600, color: r.total === 100 ? C.signal : r.total === 0 ? C.muted : C.stop }}>
                              {r.total ? r.total + "%" : "—"}
                            </td>
                            <td className="num" style={{ fontWeight: 600, color: r.tag ? C.ink : C.muted, wordBreak: "break-all", fontSize: 12.5 }}>
                              {r.tag || "—"}
                              {r.manual && (
                                <div style={{ fontWeight: 400, fontSize: 11.5, color: C.warn, wordBreak: "normal" }}>
                                  скориговано{r.by ? " · " + r.by : ""}
                                  {!finClosed && <> · <button className="link" style={{ fontSize: 11.5 }} onClick={() => resetFin(r)}>скинути</button></>}
                                </div>
                              )}
                            </td>
                            {tagOn && (() => {
                              const x = tagByRange.get(r.id);
                              return (
                                <td className="num" style={{ fontWeight: 600, color: x && x.tag ? C.plan : C.muted, wordBreak: "break-all", fontSize: 12.5, background: "#F5F7FD" }}>
                                  {tagSpanBad ? "—" : (x && x.tag) || "—"}
                                  {!tagSpanBad && x && x.note && <div style={{ fontWeight: 400, fontSize: 11.5, color: C.muted, wordBreak: "normal" }}>{x.note}</div>}
                                </td>
                              );
                            })()}
                            <td style={{ padding: 4 }}>
                              <input type="text" value={r.note} disabled={finClosed} placeholder={r.manual ? "чому змінено" : ""}
                                onChange={(ev) => setFinRecord(r.id, { note: ev.target.value })} aria-label={"Примітка, " + r.name} />
                            </td>
                          </tr>
                        );
                      })}
                      <tr>
                        <td style={{ background: "#F8FAFC" }} />
                        <td style={{ position: "sticky", left: 0, background: "#F8FAFC", color: C.muted, fontWeight: 600 }}>Разом, ставок</td>
                        <td colSpan={2} style={{ background: "#F8FAFC" }} />
                        {finCols.map((c) => (
                          <td key={c} className="num" style={{ textAlign: "center", background: "#F8FAFC", color: C.ink2 }}>
                            {num2(finShown.reduce((s, r) => s + (Number((r.alloc.find((x) => x.project === c) || {}).percent) || 0) / 100, 0)) || "—"}
                          </td>
                        ))}
                        <td colSpan={tagOn ? 4 : 3} style={{ background: "#F8FAFC" }} />
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}
              <div style={{ display: "flex", gap: 10, padding: "14px 20px", borderTop: "1px solid " + C.lineSoft, flexWrap: "wrap", alignItems: "center" }}>
                {!finClosed ? (
                  <>
                    <span className="num" style={{ color: C.muted, fontSize: 12.5 }}>
                      людей: {finData.rows.filter((r) => r.alloc.length).length}
                      {" · "}скориговано: {finData.rows.filter((r) => r.manual).length}
                      {finBad.length > 0 && <span style={{ color: C.stop }}> · сума не 100%: {finBad.length}</span>}
                    </span>
                    <button style={{ ...addBtn, marginLeft: "auto" }} onClick={closeMonth}>Закрити місяць</button>
                  </>
                ) : (
                  <>
                    <span style={{ color: C.muted, fontSize: 12.5 }}>
                      Цифри зафіксовані для фін. обліку й не змінюються, навіть якщо хтось поправить табель.
                    </span>
                    <button className="link" style={{ marginLeft: "auto" }} onClick={reopenMonth}>Відкрити знову</button>
                  </>
                )}
              </div>
            </section>

            {finLoad.list.length > 0 && (
              <section style={{ ...card, overflow: "hidden" }}>
                <div style={{ padding: "14px 20px", borderBottom: "1px solid " + C.lineSoft, display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
                  <h3 style={{ margin: 0, fontFamily: SERIF, fontSize: 16, fontWeight: 600 }}>Навантаження на команди, FTE</h3>
                  <span style={{ color: C.muted, fontSize: 12.5 }}>
                    {finLabel(finMonth)} · 1 FTE — одна повна ставка: 40% людини на проєкті = 0,4 FTE. Рахується за всіма людьми місяця, без фільтра й пошуку.
                  </span>
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table>
                    <thead>
                      <tr>
                        <th style={{ minWidth: 200, position: "sticky", left: 0, background: C.surface }}>Команда</th>
                        <th style={{ minWidth: 64, textAlign: "center" }}>Людей</th>
                        <th style={{ minWidth: 70, textAlign: "center" }}>FTE</th>
                        {finLoad.cols.map((c) => (
                          <th key={c} style={{ minWidth: 84, textAlign: "center" }}>
                            <div>{c}</div>
                            <div className="num" style={{ fontWeight: 400, color: codes[c] ? C.muted : C.stop }}>{codes[c] || "без коду"}</div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {finLoad.list.map((t) => (
                        <tr key={t.id || "none"}>
                          <td style={{ position: "sticky", left: 0, background: C.surface, fontWeight: 600, color: t.id ? C.ink : C.muted }}>{t.name}</td>
                          <td className="num" style={{ textAlign: "center", color: C.ink2 }}>{t.people}</td>
                          <td className="num" style={{ textAlign: "center", fontWeight: 600 }}>{num2(t.fte)}</td>
                          {finLoad.cols.map((c) => (
                            <td key={c} className="num" style={{ textAlign: "center", color: t.proj[c] ? C.ink2 : C.muted }}>
                              {t.proj[c] ? num2(t.proj[c]) : "—"}
                              {t.proj[c] > 0 && t.fte > 0 && <div style={{ fontSize: 11, color: C.muted }}>{Math.round((t.proj[c] / t.fte) * 100)}%</div>}
                            </td>
                          ))}
                        </tr>
                      ))}
                      <tr>
                        <td style={{ position: "sticky", left: 0, background: "#F8FAFC", color: C.muted, fontWeight: 600 }}>Разом</td>
                        <td className="num" style={{ textAlign: "center", background: "#F8FAFC", color: C.ink2 }}>{finLoad.total.people}</td>
                        <td className="num" style={{ textAlign: "center", background: "#F8FAFC", fontWeight: 600 }}>{num2(finLoad.total.fte)}</td>
                        {finLoad.cols.map((c) => (
                          <td key={c} className="num" style={{ textAlign: "center", background: "#F8FAFC", color: C.ink2 }}>{num2(finLoad.total.proj[c]) || "—"}</td>
                        ))}
                      </tr>
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        )}

        {/* ── ЗВІТ ── */}
        {tab === "remind" && isAdmin && <Reminders getToken={() => tokenRef.current} onToast={setToast} />}

        {tab === "report" && (
          <div style={{ display: "grid", gap: 20 }}>
            <section style={{ ...card, padding: 22 }}>
              <div style={{ display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
                <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>Переведення по місяцях</h2>
                <div style={{ display: "flex", gap: 6 }}>
                  {years.map((y) => <button key={y} onClick={() => { setYear(y); setOpenMonth(null); }} aria-pressed={year === y} style={chip(year === y)}>{y}</button>)}
                </div>
                <span className="num" style={{ color: C.muted }}>разом за рік: {report.total}</span>
                <button onClick={exportReport} style={{ marginLeft: "auto", cursor: "pointer", padding: "8px 14px", borderRadius: 8, border: "1px solid " + C.line, background: C.surface, color: C.ink2 }}>
                  Звіт в Excel
                </button>
              </div>
              <div style={{ marginTop: 20 }}>
                {report.months.map((m) => {
                  const open = openMonth === m.key, isNow = m.key === monthKey(today);
                  return (
                    <div key={m.key} style={{ borderBottom: "1px solid " + C.lineSoft }}>
                      <button onClick={() => setOpenMonth(open ? null : m.key)} disabled={!m.count} aria-expanded={open}
                        style={{ display: "grid", gridTemplateColumns: "110px 1fr 44px", alignItems: "center", gap: 12, width: "100%",
                          textAlign: "left", background: "none", border: "none", padding: "10px 4px", cursor: m.count ? "pointer" : "default" }}>
                        <span style={{ color: isNow ? C.ink : C.ink2, fontWeight: isNow ? 600 : 400 }}>{m.label}</span>
                        <span style={{ display: "block", height: 20, background: "#EDF1F8", borderRadius: 2 }}>
                          <span style={{ display: "block", height: "100%", width: (m.count / report.max) * 100 + "%", background: isNow ? C.signal : C.plan, borderRadius: 2 }} />
                        </span>
                        <span className="num" style={{ textAlign: "right", color: m.count ? C.ink : C.line, fontWeight: 600 }}>{m.count}</span>
                      </button>
                      {open && (
                        <div style={{ padding: "4px 4px 18px" }}>
                          <p style={{ margin: "0 0 10px", color: C.muted, fontSize: 12.5 }}>
                            Подавали: {Object.entries(m.byPP).map(([k, v]) => k + " (" + v + ")").join(", ")}
                            {m.splits > 0 && " · з розподілом на кілька проєктів: " + m.splits}
                          </p>
                          <table>
                            <thead><tr><th>Співробітник</th><th>Було</th><th>Стало</th><th>Дата</th><th>Підстава</th><th>Подав</th></tr></thead>
                            <tbody>
                              {m.items.map((t) => (
                                <tr key={t.id}>
                                  <td><button className="link" style={{ color: C.ink, textDecoration: "none" }} onClick={() => setCardId(t.employeeId)}>{nameOf(t)}</button></td>
                                  <td style={{ color: C.muted }}>{allocText(t.from)}</td>
                                  <td style={{ fontWeight: 600 }}>{allocText(t.to)}</td>
                                  <td className="num" style={{ whiteSpace: "nowrap" }}>{fmt(t.effectiveDate)}</td>
                                  <td>{t.reason}</td><td>{t.partner}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            <div className="cols" style={{ display: "grid", gridTemplateColumns: "1.5fr 1fr", gap: 20, alignItems: "start" }}>
              <section style={{ ...card, padding: 22 }}>
                <h2 style={{ margin: "0 0 4px", fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>Рух по проєктах за {year}</h2>
                <p style={{ margin: "0 0 14px", color: C.muted, fontSize: 12.5 }}>У ставках: людина на 50% дає 0,5.</p>
                <div style={{ overflowX: "auto" }}>
                  <table>
                    <thead><tr><th>Проєкт</th><th>Прийшло</th><th>Пішло</th><th>Нетто</th><th>Людей</th><th>Ставок</th></tr></thead>
                    <tbody>
                      {Object.keys(report.moves).sort((a, b) => a.localeCompare(b, "uk")).map((p) => {
                        const m = report.moves[p], net = m.in - m.out, h = report.heads[p] || { people: 0, fte: 0 };
                        return (
                          <tr key={p}>
                            <td>{p}</td>
                            <td className="num">{m.in ? round2(m.in) : "—"}</td>
                            <td className="num">{m.out ? round2(m.out) : "—"}</td>
                            <td className="num" style={{ fontWeight: 600, color: net > 0.001 ? C.signal : net < -0.001 ? C.stop : C.muted }}>{net > 0 ? "+" + round2(net) : round2(net)}</td>
                            <td className="num">{h.people || "—"}</td>
                            <td className="num">{h.fte ? round2(h.fte) : "—"}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              <div style={{ display: "grid", gap: 20 }}>
                <section style={{ ...card, padding: 22 }}>
                  <h2 style={{ margin: "0 0 14px", fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>Хто подавав за {year}</h2>
                  {Object.keys(report.ppTotals).length === 0
                    ? <p style={{ color: C.muted, margin: 0 }}>За цей рік ще немає поданих переведень.</p>
                    : <table><thead><tr><th>People Partner</th><th>Переведень</th></tr></thead>
                        <tbody>{Object.entries(report.ppTotals).sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                          <tr key={k}><td>{k}</td><td className="num">{v}</td></tr>))}</tbody></table>}
                </section>
                <section style={{ ...card, padding: 22 }}>
                  <h2 style={{ margin: "0 0 14px", fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>Підстави за {year}</h2>
                  {Object.keys(report.reasons).length === 0
                    ? <p style={{ color: C.muted, margin: 0 }}>Даних поки немає.</p>
                    : <table><thead><tr><th>Підстава</th><th>Переведень</th></tr></thead>
                        <tbody>{Object.entries(report.reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                          <tr key={k}><td>{k}</td><td className="num">{v}</td></tr>))}</tbody></table>}
                </section>
              </div>
            </div>
          </div>
        )}

        {/* ── ДОВІДНИК ── */}
        {tab === "lists" && (isAdmin || isAcc) && (
          <div style={{ display: "grid", gap: 18 }}>
            {listNote && <p role="status" style={{ margin: 0, background: C.signalSoft, border: "1px solid #BFDBFE", borderRadius: 8, padding: "10px 14px", color: C.ink2 }}>{listNote}</p>}

            <section style={{ ...card, padding: "6px 6px 0" }}>
              <div style={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
                {[["emp", "Співробітники", employees.length], ["proj", "Проєкти", allProjects.length],
                  ["legal", "Юрособи", ((settings.pay || {}).legals || []).length], ["fpv", "FPV", (fpv || []).filter((f) => f.active !== false).length],
                  ["pp", "People Partners", partners.length], ["notrack", "Трекери", ""], ["reason", "Підстави", allReasons.length],
                  ["users", "Користувачі", ""], ["cfg", "Налаштування", ""]].filter(([k]) => !isAcc || k === "emp" || k === "legal" || k === "fpv").map(([k, l, n]) => (
                  <button key={k} onClick={() => setBook(k)} aria-current={book === k}
                    style={{ cursor: "pointer", border: "none", background: book === k ? C.ink : "transparent",
                      color: book === k ? "#fff" : C.ink2, padding: "10px 16px", borderRadius: 8, marginBottom: 6,
                      fontWeight: book === k ? 600 : 400 }}>
                    {l} <span className="num" style={{ opacity: 0.7 }}>{n}</span>
                  </button>
                ))}
              </div>
            </section>

            {book === "users" && isAdmin && <UsersBook token={tokenRef.current} me={user} />}

            {(book === "legal" || book === "fpv") && (
              <PayDesk mode={book} employees={employees} setEmployees={setEmployees} fpv={fpv} setFpv={setFpv}
                settings={settings} setSettings={setSettings} codes={codes} codeList={CODES}
                spanCalculator={paySpanCalc} toParts={payParts} overtimeOf={payOvertime} token={tokenRef.current}
                setToast={setToast} pushLog={pushLog} stamp={nowISO} today={today} openCard={isAdmin || isAcc ? setCardId : null} />
            )}

            {(isAdmin || isAcc) && book === "emp" && (
              <>
                {isAdmin && (
                  <section style={{ ...card, padding: 20 }}>
                    <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
                      <div style={{ flex: "1 1 320px" }}>
                        <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>PeopleForce</h2>
                        <Info>
                          Щоночі (близько 03:00 за Києвом) лише читає PeopleForce: додає нових людей і оновлює статус «працює / звільнений». Ім'я, посаду, команди, розподіл і переведення наявних людей сама не змінює.
                          Якщо в PeopleForce змінилась посада чи БЮ — зміна з'являється нижче й чекає на ваше підтвердження. Звільнені зникають зі списків, але їхня історія лишається.
                        </Info>
                      </div>
                      {pf && pf.configured && (
                        <button style={addBtn} disabled={pfBusy} onClick={syncPf}>{pfBusy ? "Синхронізую…" : "Синхронізувати зараз"}</button>
                      )}
                    </div>
                    {pf && !pf.configured && (
                      <p style={{ margin: "12px 0 0", background: C.warnSoft, borderRadius: 8, padding: "10px 14px", color: C.ink2, fontSize: 12.5 }}>
                        Не налаштовано. Додайте у Vercel змінну <b>PEOPLEFORCE_API_KEY</b> (PeopleForce → Налаштування → API) і <b>CRON_SECRET</b> для нічного запуску, потім Redeploy.
                      </p>
                    )}
                    {pf && pf.configured && !pf.cron && (
                      <p style={{ margin: "12px 0 0", color: C.warn, fontSize: 12.5 }}>Нічний запуск вимкнено: додайте у Vercel змінну CRON_SECRET (від 16 символів). Кнопка працює й без неї.</p>
                    )}
                    {pf && pf.last && (
                      <div style={{ marginTop: 12, fontSize: 12.5 }}>
                        {pf.last.ok ? (
                          <>
                            <p style={{ margin: 0, color: C.ink2 }}>
                              Востаннє: {fmtDT(pf.last.at)} ({pf.last.by}) — у {pf.last.source === "sheet" ? "таблиці" : "PeopleForce"} {pf.last.total}; нових {pf.last.counts.added}, оновлено {pf.last.counts.updated}, звільнено {pf.last.counts.left}{pf.last.counts.removed ? ", прибрано дублів " + pf.last.counts.removed : ""}{pf.last.counts.restored ? ", відновлено з PF " + pf.last.counts.restored : ""}
                              {pf.last.counts.returned ? ", повернулися " + pf.last.counts.returned : ""}
                              {pf.last.counts.changes ? ", змін посади / БЮ " + pf.last.counts.changes : ""}.
                            </p>
                            {[["Нові", pf.last.added], ["Звільнення", pf.last.left], ["Повернулися", pf.last.returned], ["Зміни", pf.last.updated], ["Посада / БЮ", pf.last.changes]].filter(([, a]) => a && a.length).map(([l, a]) => (
                              <details key={l} style={{ marginTop: 6 }}>
                                <summary style={{ cursor: "pointer", color: C.ink2 }}>{l}: {a.length}</summary>
                                <ul style={{ margin: "6px 0 0", paddingLeft: 18, color: C.muted }}>{a.map((x, i) => <li key={i}>{x}</li>)}</ul>
                              </details>
                            ))}
                          </>
                        ) : (
                          <p role="alert" style={{ margin: 0, color: C.stop }}>Остання спроба {fmtDT(pf.last.at)} не вдалася: {pf.last.error}</p>
                        )}
                      </div>
                    )}
                  </section>
                )}
                {isAdmin && pf && (pf.changes || []).length > 0 && (
                  <PfChanges changes={pf.changes} buMap={pf.buMap || {}} employees={employees} transfers={transfers} teams={teams}
                    projects={allProjects.filter((x) => !offProject(x))} codes={codes} onDecide={decidePf} />
                )}
                <section
                  onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files?.[0]; if (f) handleFile(f); }}
                  style={{ ...card, padding: 20, borderStyle: dragOver ? "dashed" : "solid", borderColor: dragOver ? C.signal : C.line, background: dragOver ? C.signalSoft : C.surface }}>
                  <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
                    <div style={{ flex: "1 1 320px" }}>
                      <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>Заливка списку</h2>
                      <Info>
                        Перетягніть сюди Excel або CSV чи оберіть файл. Колонки розпізнаються за шапкою: ім'я одним стовпчиком
                        або «Ім'я» + «Прізвище», а також ідентифікатор, посада, проєкт і відсоток.
                      </Info>
                    </div>
                    <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                      <button className="ghost" onClick={() => buildTemplate(allProjects, partners)}>Шаблон</button>
                      <button style={addBtn} onClick={() => fileRef.current?.click()}>Обрати файл</button>
                      <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: "none" }} aria-label="Файл зі списком співробітників"
                        onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ""; }} />
                    </div>
                  </div>

                  {importError && <p role="alert" style={{ margin: "14px 0 0", background: C.stopSoft, borderRadius: 8, padding: "12px 14px", color: C.stop }}>{importError}</p>}

                  {preview && (
                    <div style={{ marginTop: 16, background: "#F8FAFC", border: "1px solid " + C.lineSoft, borderRadius: 8, padding: "16px 18px" }}>
                      <p style={{ margin: 0, fontWeight: 600 }}>
                        «{preview.fileName}»: {preview.list.length} співробітників
                        {preview.projects.length ? ", " + preview.projects.length + " проєктів" : ""}
                        {preview.partners.length ? ", " + preview.partners.length + " People Partners" : ""}
                      </p>
                      <p style={{ margin: "6px 0 0", color: C.muted, fontSize: 12.5 }}>Колонки: {preview.head.filter(Boolean).join(" · ")}</p>
                      {preview.warnings.map((w, i) => <p key={i} style={{ margin: "8px 0 0", color: C.warn, fontSize: 12.5 }}>{w}</p>)}

                      {preview.needProject && (
                        <div style={{ marginTop: 12, background: C.surface, border: "1px solid " + C.lineSoft, borderRadius: 8, padding: "12px 14px" }}>
                          <p style={{ margin: 0, color: C.warn, fontSize: 12.5 }}>
                            Стовпчика з проєктом у файлі немає. Оберіть, звідки його брати, або зарахуйте всіх на один — далі розведете переведеннями.
                          </p>
                          <div style={{ display: "flex", gap: 10, marginTop: 10, flexWrap: "wrap" }}>
                            <div style={{ flex: "1 1 260px" }}>
                              <label style={label} htmlFor="pcol">Проєкт брати зі стовпчика</label>
                              <select id="pcol" value={preview.projectCol} onChange={(e) => setPreview((p) => ({ ...p, projectCol: e.target.value }))}>
                                {preview.candidates.map((c) => <option key={c.i} value={String(c.i)}>{c.head} — напр. «{c.sample}»</option>)}
                                <option value="">— усіх на один проєкт —</option>
                              </select>
                            </div>
                            {preview.projectCol === "" && (
                              <div style={{ flex: "1 1 200px" }}>
                                <label style={label} htmlFor="pfall">Зарахувати всіх на</label>
                                <input id="pfall" type="text" list="projects" value={preview.fallback}
                                  onChange={(e) => setPreview((p) => ({ ...p, fallback: e.target.value }))} />
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      <Info>
                        Вийде так: {resolveImport(preview).slice(0, 3).map((x) => x.name + (x.position ? " (" + x.position + ")" : "") + " — " + allocText(x.alloc)).join(" · ")}
                        {preview.list.length > 3 ? " …" : ""}
                      </Info>

                      <div style={{ display: "flex", gap: 10, marginTop: 14, flexWrap: "wrap", alignItems: "center" }}>
                        <button style={addBtn} onClick={() => applyImport("merge")}>Додати до довідника</button>
                        {isAdmin && <button className="ghost" onClick={() => applyImport("replace")}>Замінити весь довідник</button>}
                        <button className="ghost" onClick={() => setPreview(null)}>Скасувати</button>
                        <span style={{ color: C.muted, fontSize: 12.5 }}>Збіг за ідентифікатором або іменем оновить людину, а не створить дубль.</span>
                      </div>
                    </div>
                  )}
                </section>

                <section style={{ ...card, overflow: "hidden" }}>
                  <div style={{ padding: "14px 18px", borderBottom: "1px solid " + C.lineSoft, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                    <input type="text" value={empQuery} onChange={(e) => { setEmpQuery(e.target.value); setEmpShown(60); }}
                      placeholder="Пошук за іменем, посадою, ід або проєктом" aria-label="Пошук у довіднику" style={{ width: 300 }} />
                    <span className="num" style={{ color: C.muted, fontSize: 12.5 }}>
                      {bookRows.length === employees.length
                        ? employees.length + " " + plural(employees.length, "запис", "записи", "записів")
                        : "знайдено " + bookRows.length + " з " + employees.length}
                    </span>
                    {goneCount > 0 && (
                      <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12.5, color: C.ink2, cursor: "pointer" }}>
                        <input type="checkbox" checked={showGone} onChange={(e) => setShowGone(e.target.checked)} style={{ width: "auto" }} />
                        показати звільнених ({goneCount})
                      </label>
                    )}
                  </div>

                  {employees.length === 0 ? (
                    <p style={{ padding: "40px 20px", margin: 0, color: C.muted, textAlign: "center" }}>
                      Довідник порожній. Залийте файл зі списком вище — або додайте першу людину внизу.
                    </p>
                  ) : (
                    <div style={{ overflowX: "auto" }}>
                      <table>
                        <thead><tr>
                          <th style={{ width: 44 }}>№</th>
                          {[["name", "Ім'я"], ["position", "Посада"], ["project", "Зараз на проєктах"]].map(([k, l]) => (
                            <th key={k} style={{ width: k === "name" ? 240 : k === "position" ? 230 : undefined }}>
                              <button className="link" onClick={() => setEmpSort((s2) => ({ key: k, dir: s2.key === k && s2.dir === "asc" ? "desc" : "asc" }))}
                                style={{ color: empSort.key === k ? C.ink : C.muted, textDecoration: "none", fontWeight: 600, fontSize: 12 }}>
                                {l}{empSort.key === k ? (empSort.dir === "asc" ? " ↑" : " ↓") : ""}
                              </button>
                            </th>
                          ))}
                          <th style={{ width: 160 }}>Команда</th>
                          <th style={{ width: 160 }}>Початковий проєкт</th>
                          <th style={{ width: 110 }}>Переведень</th>
                          <th style={{ width: 84 }} title="Розподіл подається раз на місяць у періоді 16–кінець місяця; оплата раз на місяць">Парттайм</th>
                          <th style={{ width: 44 }} />
                        </tr></thead>
                        <tbody>
                          {bookRows.slice(0, empShown).map((e, i) => {
                            const n = transfersOf(e.id);
                            return (
                              <tr key={e.id}>
                                <td className="num" style={{ color: C.muted }}>{i + 1}</td>
                                <td style={e.leftOn && e.leftOn < today ? { opacity: 0.6 } : undefined}>
                                  <TextCell value={e.name} aria="Ім'я співробітника" onCommit={(v) => renameEmployee(e.id, v)} />
                                  <div style={{ color: C.muted, fontSize: 11.5, marginTop: 2 }}>
                                    {[e.extId && "ід " + e.extId, e.pfId && "PeopleForce"].filter(Boolean).join(" · ")}
                                  </div>
                                  {ident && (ident.byId[e.id] || []).length > 0 && (
                                    <div style={{ color: C.muted, fontSize: 11.5, marginTop: 2 }}>{(ident.byId[e.id] || []).map((a) => (ident.systems[a.sys] || a.sys) + ": " + (a.name || a.email)).join(" · ")}</div>
                                  )}
                                  {e.leftOn && (
                                    <div style={{ color: C.stop, fontSize: 11.5, marginTop: 2 }}>{e.leftOn < today ? "звільнено" : "звільняється"} {fmt(e.leftOn)}</div>
                                  )}
                                </td>
                                <td>
                                  <TextCell value={e.position || ""} placeholder="—" aria="Посада"
                                    onCommit={(v) => setEmployees((p) => p.map((x) => x.id === e.id ? { ...x, position: v, updatedAt: nowISO() } : x))} />
                                  {(e.department || e.division) && <div style={{ color: C.muted, fontSize: 11.5, marginTop: 2 }}>{[e.division, e.department].filter(Boolean).join(" / ")}</div>}
                                </td>
                                <td>{allocText(allocAt(e, transfers, today))}</td>
                                <td>
                                  <select value={e.teamId || ""} onChange={(ev) => joinTeam(e.id, ev.target.value)} aria-label="Команда" style={{ padding: "7px 9px" }}>
                                    <option value="">—</option>
                                    {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                                  </select>
                                </td>
                                <td>
                                  {asAlloc(e.base).length > 1
                                    ? <span style={{ fontSize: 12.5, color: C.muted }}>{allocText(asAlloc(e.base))}</span>
                                    : <select value={asAlloc(e.base)[0]?.project || ""}
                                        onChange={(ev) => setEmployees((p) => p.map((x) => x.id === e.id ? { ...x, base: ev.target.value, updatedAt: nowISO() } : x))}
                                        aria-label="Початковий проєкт" style={{ padding: "7px 9px" }}>
                                        <option value="">— не розподілено</option>
                                        {allProjects.filter((pr) => !offProject(pr) || pr === (asAlloc(e.base)[0] || {}).project).map((pr) => <option key={pr} value={pr}>{pr}</option>)}
                                      </select>}
                                </td>
                                <td>{n ? <button className="link" onClick={() => setCardId(e.id)}>{n} — історія</button> : <button className="link" style={{ color: C.muted }} onClick={() => setCardId(e.id)}>картка</button>}</td>
                                <td style={{ textAlign: "center" }}>
                                  <input type="checkbox" checked={!!e.partTime} disabled={!isAdmin} style={{ width: "auto" }} aria-label={"Парттайм: " + e.name}
                                    onChange={(ev) => { setEmp(e.id, { partTime: ev.target.checked }); pushLog(ev.target.checked ? "позначив парттайм" : "зняв позначку парттайм", e.name); }} />
                                </td>
                                <td>{isAdmin && <button className="del" onClick={() => removeEmployee(e.id)} title="Прибрати з довідника" aria-label={"Прибрати " + e.name}>✕</button>}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                      {bookRows.length > empShown && (
                        <div style={{ padding: "14px 18px", borderTop: "1px solid " + C.lineSoft, display: "flex", gap: 10, alignItems: "center" }}>
                          <button className="ghost" onClick={() => setEmpShown((n) => n + 60)}>Показати ще 60</button>
                          <button className="ghost" onClick={() => setEmpShown(bookRows.length)}>Показати всі {bookRows.length}</button>
                        </div>
                      )}
                    </div>
                  )}

                  <div style={{ display: "flex", gap: 10, padding: "14px 18px", borderTop: "1px solid " + C.lineSoft, flexWrap: "wrap" }}>
                    <input type="text" value={newEmp} onChange={(e) => setNewEmp(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addEmployee()}
                      placeholder="Ім'я та прізвище" aria-label="Новий співробітник" style={{ flex: "2 1 200px", width: "auto" }} />
                    <input type="text" value={newEmpPosition} onChange={(e) => setNewEmpPosition(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addEmployee()}
                      placeholder="Посада" aria-label="Посада нового співробітника" style={{ flex: "2 1 180px", width: "auto" }} />
                    <input type="text" list="projects" value={newEmpProject} onChange={(e) => setNewEmpProject(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addEmployee()}
                      placeholder="Проєкт (необов'язково)" aria-label="Проєкт нового співробітника" style={{ flex: "1 1 200px", width: "auto" }} />
                    <button onClick={addEmployee} style={addBtn}>Додати</button>
                  </div>
                </section>
              </>
            )}

            {isAdmin && book === "proj" && (
              <section style={{ ...card, overflow: "hidden" }}>
                <div style={{ padding: "16px 18px", borderBottom: "1px solid " + C.lineSoft }}>
                  <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>Проєкти</h2>
                  <Info>
                    Порядок у таблиці задає порядок колонок у табелі, фін. обліку, звітах і списках вибору. Неактивний проєкт
                    зникає з вибору для нових переведень, з Google Форми й з колонок табеля, але лишається в історії та звітах.
                    Код потрібен для тегів на кшталт cbx-47,cbx_pos-13,grp-40.
                  </Info>
                  <div style={{ display: "flex", gap: 10, marginTop: 10, flexWrap: "wrap", alignItems: "center" }}>
                    <button className="ghost" onClick={suggestCodes}>Підказати коди за назвами</button>
                    <span style={{ color: C.muted, fontSize: 12.5 }}>Доступні: {CODES.join(", ")}</span>
                    <button className="ghost" onClick={() => setPmImport(pmImport == null ? "" : null)}>Вставити список PM</button>
                  </div>
                  {pmImport != null && (
                    <div style={{ marginTop: 12, display: "grid", gap: 8 }}>
                      <textarea value={pmImport} onChange={(e) => setPmImport(e.target.value)} rows={7} aria-label="Список PM"
                        placeholder={"Проєкт - PM; ще один PM\nПроєкт1; Проєкт2 - PM"}
                        style={{ width: "100%", boxSizing: "border-box", font: "inherit", padding: "10px 12px", border: "1px solid " + C.line, borderRadius: 8 }} />
                      {pmParsed && (pmParsed.rows.length > 0 || pmParsed.unknown.length > 0) && (
                        <div style={{ fontSize: 12.5, color: C.ink2 }}>
                          {pmParsed.rows.map((r) => <div key={r.project}><b>{r.project}</b> → {pmText(r.pm)}</div>)}
                          {pmParsed.unknown.length > 0 && <div style={{ color: C.warn, marginTop: 4 }}>Не знайдено в довіднику проєктів: {pmParsed.unknown.join("; ")}</div>}
                        </div>
                      )}
                      <div><button className="ghost" disabled={!pmParsed || !pmParsed.rows.length} onClick={applyPmImport}>Призначити</button></div>
                    </div>
                  )}
                </div>
                {allProjects.length === 0 ? (
                  <p style={{ padding: "36px 20px", margin: 0, color: C.muted, textAlign: "center" }}>Проєктів ще немає. Додайте перший унизу або залийте список співробітників — проєкти підтягнуться з файлу.</p>
                ) : (
                  <div style={{ overflowX: "auto" }}>
                    <table>
                      <thead><tr><th style={{ width: 86 }}>Порядок</th><th>Назва</th><th style={{ width: 96 }}>Активний</th><th style={{ width: 130 }}>Код для тегів</th><th style={{ width: 190 }}>PM, який погоджує</th><th style={{ width: 80 }}>Людей</th><th style={{ width: 80 }}>Ставок</th><th style={{ width: 100 }}>Переведень</th><th style={{ width: 44 }} /></tr></thead>
                      <tbody>
                        {orderedProjects.map((p, i) => (
                          <tr key={p} style={offProject(p) ? { background: "#F8FAFC", color: C.muted } : undefined}>
                            <td style={{ whiteSpace: "nowrap" }}>
                              <span className="num" style={{ display: "inline-block", width: 20, color: C.muted, fontSize: 12 }}>{i + 1}</span>
                              <button className="del" disabled={i === 0} onClick={() => moveProject(p, -1)} aria-label="Вище" style={{ opacity: i === 0 ? 0.3 : 1 }}>↑</button>
                              <button className="del" disabled={i === orderedProjects.length - 1} onClick={() => moveProject(p, 1)} aria-label="Нижче" style={{ opacity: i === orderedProjects.length - 1 ? 0.3 : 1 }}>↓</button>
                            </td>
                            <td><TextCell value={p} aria="Назва проєкту" onCommit={(v) => renameProject(p, v)} /></td>
                            <td>
                              <label style={{ display: "flex", gap: 6, alignItems: "center", cursor: isAdmin ? "pointer" : "default", fontSize: 12.5 }}>
                                <input type="checkbox" checked={!offProject(p)} disabled={!isAdmin} onChange={() => toggleProjectActive(p)} style={{ width: "auto" }} aria-label={"Проєкт " + p + " активний"} />
                                {offProject(p) ? "ні" : "так"}
                              </label>
                            </td>
                            <td>
                              <input type="text" list="codes" defaultValue={codes[p] || ""} placeholder="напр. cbx" aria-label={"Код проєкту " + p}
                                onBlur={(e) => { const v = e.target.value.trim().toLowerCase(); if (v !== (codes[p] || "")) setCode(p, v); }}
                                style={{ padding: "7px 9px" }} />
                            </td>
                            <td>
                              <TextCell value={pms[p] || ""} placeholder="ім'я PM; ще один PM" aria={"PM проєкту " + p} onCommit={(v) => setPM(p, v)} />
                            </td>
                            <td className="num">{onProject(p) || "—"}</td>
                            <td className="num">{fteOn(p) ? round2(fteOn(p)) : "—"}</td>
                            <td className="num">{usesProject(p) || "—"}</td>
                            <td>{isAdmin && <button className="del" onClick={() => removeProject(p)} title="Прибрати проєкт" aria-label={"Прибрати " + p}>✕</button>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div style={{ display: "flex", gap: 10, padding: "14px 18px", borderTop: "1px solid " + C.lineSoft }}>
                  <datalist id="codes">{CODES.map((x) => <option key={x} value={x} />)}</datalist>
                  <input type="text" value={newProject} onChange={(e) => setNewProject(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addProject()}
                    placeholder="Назва проєкту" aria-label="Новий проєкт" />
                  <button onClick={addProject} style={addBtn}>Додати</button>
                </div>
              </section>
            )}

            {isAdmin && book === "cfg" && (
              <section style={{ ...card, padding: 22, maxWidth: 720 }}>
                <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>Погодження</h2>
                <p style={{ margin: "6px 0 0", color: C.ink2 }}>
                  Переведення діє з дати незалежно від погодження. Питання лише в тому, чиє підтвердження вважати обов'язковим.
                </p>
                <div style={{ display: "grid", gap: 10, marginTop: 16 }}>
                  {[["give", "Тільки той, хто віддає людину", "PM, у якого людину забирають, підтверджує або заперечує. Той, хто приймає, бачить запис до відома."],
                    ["both", "Обидві сторони", "Підтверджують і той, хто віддає, і той, хто приймає. Довше, але жоден PM не дізнається про зміну постфактум."]].map(([k, title, desc]) => {
                    const on = settings.approvalMode === k;
                    return (
                      <button key={k} disabled={!isAdmin}
                        onClick={() => { setSettings((x) => ({ ...x, approvalMode: k })); pushLog("змінив режим погодження", title); }}
                        style={{ textAlign: "left", cursor: isAdmin ? "pointer" : "default", borderRadius: 8, padding: "14px 16px",
                          border: "1px solid " + (on ? C.signal : C.line), background: on ? C.signalSoft : C.surface }}>
                        <div style={{ fontWeight: 600, color: on ? C.signal : C.ink }}>{title}</div>
                        <div style={{ color: C.ink2, fontSize: 13, marginTop: 4 }}>{desc}</div>
                      </button>
                    );
                  })}
                </div>
                {!isAdmin && <p style={{ color: C.muted, fontSize: 12.5, marginTop: 12 }}>Змінювати може адміністратор.</p>}
                <h2 style={{ margin: "28px 0 0", fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>Команди і відповідальні</h2>
                <p style={{ margin: "6px 0 0", color: C.ink2 }}>
                  Відповідальний вносить відсотки залученості своєї команди. Люди прикріплюються у «Табель → Табель команд»
                  або колонкою «Команда» в таблиці співробітників. Ім'я відповідального має точно збігатися з іменем його
                  облікового запису у вкладці «Користувачі» — інакше він побачить порожню команду.
                  </p>
                <div style={{ overflowX: "auto", marginTop: 12 }}>
                  <table>
                    <thead><tr><th>Команда</th><th style={{ width: 220 }}>Відповідальний за %</th><th style={{ width: 90 }}>Людей</th><th style={{ width: 44 }} /></tr></thead>
                    <tbody>
                      {teams.map((t) => (
                        <tr key={t.id}>
                          <td><TextCell value={t.name} aria="Назва команди" onCommit={(v) => editTeam(t.id, (x) => ({ ...x, name: v }))} /></td>
                          <td>
                            <input type="text" list="people" defaultValue={t.owner || ""} placeholder="ім'я" aria-label={"Відповідальний за " + t.name}
                              disabled={!isAdmin} style={{ padding: "7px 9px", background: isAdmin ? C.surface : "#F1F4F9" }}
                              onBlur={(e) => { const v = e.target.value.trim(); if (v !== (t.owner || "")) setTeamOwner(t.id, v); }} />
                          </td>
                          <td className="num">{teamMembers(t.id).length || "—"}</td>
                          <td>{isAdmin && <button className="del" onClick={() => removeTeam(t.id)} aria-label={"Прибрати " + t.name}>✕</button>}</td>
                        </tr>
                      ))}
                      {teams.length === 0 && <tr><td colSpan={4} style={{ color: C.muted, padding: 20, textAlign: "center" }}>Команд ще немає.</td></tr>}
                    </tbody>
                  </table>
                </div>
                <datalist id="people">{uniq([...partners, ...allPMs, ...employees.map((e) => e.name)]).map((n) => <option key={n} value={n} />)}</datalist>
                <div style={{ display: "flex", gap: 10, marginTop: 12, flexWrap: "wrap" }}>
                  <input type="text" value={newTeam} onChange={(e) => setNewTeam(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addTeam()}
                    placeholder="Назва нової команди" aria-label="Нова команда" style={{ flex: "1 1 240px", width: "auto" }} />
                  <button onClick={addTeam} style={addBtn}>Додати команду</button>
                </div>

                <Info style={{ marginTop: 24 }}>
                  PM призначаються у вкладці «Проєкти». На проєкті може бути кілька PM — впишіть імена через «;» (наприклад, «Іваненко Іван; Петренко Петро»):
                  погодити переведення чи підтвердити години може будь-хто з них. Проєкт без PM нікому погоджувати — такі записи підсвічуються в «Погодженні».
                  {allProjects.filter((x) => !pmList(pms[x]).length).length > 0 && " Зараз без PM: " + allProjects.filter((x) => !pmList(pms[x]).length).length + "."}
                </Info>
              </section>
            )}

            {isAdmin && book === "notrack" && <TrackerBook token={tokenRef.current} C={C} card={card} setToast={setToast} onApiError={onApiError} />}

            {isAdmin && book === "pp" && (
              <section style={{ ...card, overflow: "hidden" }}>
                <div style={{ padding: "16px 18px", borderBottom: "1px solid " + C.lineSoft }}>
                  <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>People Partners</h2>
                  <Info>
                    Список підказок для форми переведень. Це не логіни — керування обліковими записами й ролями тепер у вкладці «Користувачі».
                  </Info>
                </div>
                {partners.length === 0 ? (
                  <p style={{ padding: "36px 20px", margin: 0, color: C.muted, textAlign: "center" }}>Поки що нікого. Додайте тих, хто подає переведення.</p>
                ) : (
                  <div style={{ overflowX: "auto" }}>
                    <table>
                      <thead><tr><th>Ім'я</th><th style={{ width: 120 }}>Переведень</th><th style={{ width: 44 }} /></tr></thead>
                      <tbody>
                        {partners.map((p) => (
                          <tr key={p}>
                            <td><TextCell value={p} aria="Ім'я People Partner" onCommit={(v) => renamePartner(p, v)} /></td>
                            <td className="num">{usesPartner(p) || "—"}</td>
                            <td>{isAdmin && <button className="del" onClick={() => removePartner(p)} title="Прибрати" aria-label={"Прибрати " + p}>✕</button>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div style={{ display: "flex", gap: 10, padding: "14px 18px", borderTop: "1px solid " + C.lineSoft }}>
                  <input type="text" value={newPartner} onChange={(e) => setNewPartner(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addPartner()}
                    placeholder="Ім'я та прізвище" aria-label="Новий People Partner" />
                  <button onClick={addPartner} style={addBtn}>Додати</button>
                </div>
              </section>
            )}

            {isAdmin && book === "reason" && (
              <section style={{ ...card, overflow: "hidden" }}>
                <div style={{ padding: "16px 18px", borderBottom: "1px solid " + C.lineSoft }}>
                  <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>Підстави переведення</h2>
                  <Info>
                    Підказки у формі й розбивка у звіті. Нова підстава, вписана у форму, потрапляє сюди сама.
                  </Info>
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table>
                    <thead><tr><th>Підстава</th><th style={{ width: 110 }}>Використань</th><th style={{ width: 44 }} /></tr></thead>
                    <tbody>
                      {allReasons.map((r) => (
                        <tr key={r}>
                          <td><TextCell value={r} aria="Підстава переведення" onCommit={(v) => renameReason(r, v)} /></td>
                          <td className="num">{usesReason(r) || "—"}</td>
                          <td>{isAdmin && <button className="del" onClick={() => removeReason(r)} title="Прибрати підставу" aria-label={"Прибрати " + r}>✕</button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div style={{ display: "flex", gap: 10, padding: "14px 18px", borderTop: "1px solid " + C.lineSoft }}>
                  <input type="text" value={newReason} onChange={(e) => setNewReason(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addReason()}
                    placeholder="Напр. «Заміна на час відпустки»" aria-label="Нова підстава" />
                  <button onClick={addReason} style={addBtn}>Додати</button>
                </div>
              </section>
            )}
          </div>
        )}

        <p style={{ color: C.muted, fontSize: 12.5, marginTop: 18 }}>
          Дані на сервері й спільні для команди, синхронізація — раз на 60 секунд.
          Права перевіряються і в інтерфейсі, і на сервері: чуже переведення не збережеться, навіть якщо обійти інтерфейс.
        </p>
      </main>
            </div>
          </>
        );
      })()}

      {/* ── КАРТКА СПІВРОБІТНИКА ── */}
      {cardEmp && (() => {
        const hist = transfers.filter((t) => t.employeeId === cardEmp.id)
          .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate) || b.createdAt.localeCompare(a.createdAt));
        const now = allocAt(cardEmp, transfers, today);
        const last = hist.filter((t) => !t.cancelled && t.effectiveDate <= today).sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate))[0];
        const since = last ? daysBetween(last.effectiveDate, today) : null;
        return (
          <div onClick={() => setCardId(null)} role="dialog" aria-modal="true" aria-label={"Картка: " + cardEmp.name}
            style={{ position: "fixed", inset: 0, background: "rgba(20,30,56,.45)", display: "grid", placeItems: "center", padding: 20, zIndex: 20 }}>
            <div onClick={(e) => e.stopPropagation()} style={{ ...card, width: "100%", maxWidth: 760, maxHeight: "86vh", overflowY: "auto" }}>
              <div style={{ padding: "20px 22px", borderBottom: "1px solid " + C.lineSoft, display: "flex", justifyContent: "space-between", gap: 14, alignItems: "flex-start" }}>
                <div>
                  <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 20, fontWeight: 600 }}>{cardEmp.name}</h2>
                  {(cardEmp.position || cardEmp.extId) && (
                    <p style={{ margin: "3px 0 0", color: C.muted, fontSize: 13 }}>
                      {cardEmp.position}{cardEmp.position && cardEmp.extId ? " · " : ""}{cardEmp.extId ? "ід " + cardEmp.extId : ""}
                    </p>
                  )}
                  <p style={{ margin: "4px 0 0", color: C.ink2 }}>
                    {allocText(now)}
                    {since !== null && <span style={{ color: C.muted }}> · так уже {since} {plural(since, "день", "дні", "днів")}</span>}
                  </p>
                  <p className="num" style={{ margin: "6px 0 0", color: C.signal, fontWeight: 600, fontSize: 13 }}>
                    {((cardEmp.teamAlloc || []).length ? tagOf(cardEmp.teamAlloc, codes) : tagOf(now, codes)) || ""}
                  </p>
                  <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10, fontSize: 13, color: C.ink2, cursor: isAdmin ? "pointer" : "default" }}
                    title="Розподіл такої людини подається один раз на місяць у періоді 16–кінець місяця, а перша половина бере його ж.">
                    <input type="checkbox" checked={!!cardEmp.partTime} disabled={!isAdmin} style={{ width: "auto" }}
                      onChange={(ev) => { setEmp(cardEmp.id, { partTime: ev.target.checked }); pushLog(ev.target.checked ? "позначив парттайм" : "зняв позначку парттайм", cardEmp.name); }} />
                    Парттайм — розподіл подається раз на місяць (у періоді 16–кінець місяця)
                  </label>
                  <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8, fontSize: 13, color: C.ink2, cursor: isAdmin ? "pointer" : "default" }}
                    title="У Табелі з'явиться колонка «Овертайм, год» для цієї людини; години підуть бухгалтеру у відомості ЗП.">
                    <input type="checkbox" checked={!!cardEmp.overtimeOk} disabled={!isAdmin} style={{ width: "auto" }}
                      onChange={(ev) => { setEmp(cardEmp.id, { overtimeOk: ev.target.checked }); pushLog(ev.target.checked ? "дозволив овертайм" : "зняв дозвіл на овертайм", cardEmp.name); }} />
                    Овертайм дозволено — його вносять у Табелі й бачить бухгалтер
                  </label>
                </div>
                <button className="del" onClick={() => setCardId(null)} aria-label="Закрити">✕</button>
              </div>

              {isAdmin && ident && (
                <div style={{ padding: "12px 22px", borderBottom: "1px solid " + C.lineSoft }}>
                  <div style={{ fontSize: 12.5, color: C.muted, marginBottom: 6 }}>Акаунти в трекерах (ClickUp, Redmine){cardEmp.email ? " · email в Allocate: " + cardEmp.email : ""}</div>
                  <TrackerAccounts token={tokenRef.current} employeeId={cardEmp.id} accounts={ident.byId[cardEmp.id] || []} systems={ident.systems} onData={putIdent} setToast={setToast} C={C} />
                </div>
              )}

              <div style={{ padding: "16px 22px" }}>
                {now.map((x) => (
                  <div key={x.project} style={{ marginBottom: 10 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                      <span>{x.project}</span><span className="num" style={{ color: C.muted }}>{round2(x.percent)}%</span>
                    </div>
                    <div style={{ height: 8, background: "#EDF1F8", borderRadius: 2, marginTop: 4 }}>
                      <div style={{ height: "100%", width: x.percent + "%", background: C.signal, borderRadius: 2 }} />
                    </div>
                  </div>
                ))}
              </div>

              <div style={{ padding: "6px 22px 22px" }}>
                <h3 style={{ margin: "0 0 12px", fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>Історія</h3>
                {hist.length === 0 ? (
                  <p style={{ color: C.muted, margin: 0 }}>Переведень ще не було. Стартовий проєкт: {allocText(asAlloc(cardEmp.base))}.</p>
                ) : hist.map((t) => {
                  const st = statusOf(t, today);
                  return (
                    <div key={t.id} style={{ display: "grid", gridTemplateColumns: "96px 1fr", gap: 14, padding: "12px 0", borderTop: "1px solid " + C.lineSoft }}>
                      <div className="num" style={{ color: C.ink2, fontWeight: 600 }}>
                        {fmt(t.effectiveDate)}
                        {t.temporary && <div style={{ fontWeight: 400, color: C.muted, fontSize: 12 }}>до {fmt(t.returnDate)}</div>}
                      </div>
                      <div>
                        <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                          <span style={{ color: C.muted }}>{allocText(t.from)}</span>
                          <span style={{ color: C.line }}>→</span>
                          <span style={{ fontWeight: 600 }}>{allocText(t.to)}</span>
                          <span style={{ background: STATUS[st].bg, color: STATUS[st].fg, borderRadius: 8, padding: "2px 7px", fontSize: 11.5, fontWeight: 600 }}>{STATUS[st].label}</span>
                        </div>
                        <div style={{ color: C.ink2, fontSize: 13, marginTop: 4 }}>{t.reason}{t.note ? " · " + t.note : ""}</div>
                        <div style={{ color: C.muted, fontSize: 12, marginTop: 3 }}>
                          подав(ла) {t.partner || "—"} · створено {fmtDT(t.createdAt)}
                          {canCancel(t)
                            ? <>
                                <button className="link" style={{ color: C.ink2, marginLeft: 10 }} onClick={() => { setCardId(null); openEdit(t); }}>змінити</button>
                                <button className="link" style={{ color: C.ink2, marginLeft: 10 }} onClick={() => toggleCancel(t)}>{t.cancelled ? "відновити" : "скасувати"}</button>
                              </>
                            : <span style={{ marginLeft: 10 }} title="Чужий запис">🔒</span>}
                        {t.editedBy && <div style={{ color: C.warn, fontSize: 12, marginTop: 2 }}>змінив(ла) {t.editedBy}, {fmtDT(t.editedAt)}</div>}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {!isAcc && (
                <div style={{ padding: "0 22px 22px" }}>
                  <button style={{ ...addBtn, background: C.signal, fontWeight: 600 }}
                    onClick={() => { setSelectedId(cardEmp.id); resetDist(); setErrors([]); setTab("form"); setCardId(null); }}>
                    Створити переведення
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* ── РЕДАГУВАННЯ ЗАПИСУ ── */}
      {edit && editId && (() => {
        const t = transfers.find((x) => x.id === editId);
        if (!t) return null;
        return (
          <div onClick={() => { setEditId(null); setEdit(null); }} role="dialog" aria-modal="true" aria-label="Редагування переведення"
            style={{ position: "fixed", inset: 0, background: "rgba(20,30,56,.45)", display: "grid", placeItems: "center", padding: 20, zIndex: 25 }}>
            <div onClick={(e) => e.stopPropagation()} style={{ ...card, width: "100%", maxWidth: 620, maxHeight: "88vh", overflowY: "auto" }}>
              <div style={{ padding: "20px 22px", borderBottom: "1px solid " + C.lineSoft }}>
                <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>Змінити переведення</h2>
                <p style={{ margin: "4px 0 0", color: C.muted, fontSize: 12.5 }}>
                  {nameOf(t)} · подано {fmtDT(t.createdAt)} · «Було: {allocText(t.from)}» лишається як у момент подання.
                </p>
              </div>

              <div style={{ padding: "18px 22px" }}>
                <span style={label}>Розподіл після переведення</span>
                <div style={{ display: "grid", gap: 8 }}>
                  {edit.dist.map((r, i) => (
                    <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 92px 30px", gap: 6, alignItems: "center" }}>
                      <input type="text" list="projects" value={r.project} onChange={(ev) => setEditRow(i, { project: ev.target.value })}
                        placeholder="проєкт" aria-label={"Проєкт " + (i + 1)} />
                      <div style={{ position: "relative" }}>
                        <input type="number" className="num" min="0" max="100" value={r.percent}
                          onChange={(ev) => setEditRow(i, { percent: ev.target.value === "" ? "" : Number(ev.target.value) })}
                          aria-label={"Відсоток " + (i + 1)} style={{ paddingRight: 26, textAlign: "right" }} />
                        <span style={{ position: "absolute", right: 9, top: 10, color: C.muted, pointerEvents: "none" }}>%</span>
                      </div>
                      {edit.dist.length > 1 ? <button className="del" onClick={() => dropEditRow(i)} aria-label="Прибрати рядок">✕</button> : <span />}
                    </div>
                  ))}
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10 }}>
                  <button className="ghost" onClick={addEditRow}>+ Ще один проєкт</button>
                  <span className="num" style={{ marginLeft: "auto", fontWeight: 600, color: editTotal === 100 ? C.signal : C.stop }}>
                    {editTotal === 100 ? "разом 100%" : "разом " + round2(editTotal) + "%"}
                  </span>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 14, marginTop: 18 }}>
                  <div>
                    <label style={label} htmlFor="eeff">Дата переведення</label>
                    <input id="eeff" type="date" value={edit.effectiveDate} onChange={(e) => setEdit((d) => ({ ...d, effectiveDate: e.target.value }))} />
                  </div>
                  <div>
                    <span style={label}>Тип</span>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button onClick={() => setEdit((d) => ({ ...d, temporary: false }))} style={{ ...chip(!edit.temporary), flex: 1, padding: "9px 10px" }}>Постійне</button>
                      <button onClick={() => setEdit((d) => ({ ...d, temporary: true }))} style={{ ...chip(edit.temporary), flex: 1, padding: "9px 10px" }}>Тимчасове</button>
                    </div>
                  </div>
                  <div>
                    <label style={{ ...label, color: edit.temporary ? C.muted : C.line }} htmlFor="eret">Повернення</label>
                    <input id="eret" type="date" value={edit.returnDate} disabled={!edit.temporary}
                      onChange={(e) => setEdit((d) => ({ ...d, returnDate: e.target.value }))}
                      style={{ background: edit.temporary ? C.surface : "#F1F4F9", color: edit.temporary ? C.ink : C.muted }} />
                  </div>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 14, marginTop: 14 }}>
                  <div>
                    <label style={label} htmlFor="ereason">Підстава</label>
                    <input id="ereason" type="text" list="reasons" value={edit.reason} onChange={(e) => setEdit((d) => ({ ...d, reason: e.target.value }))} />
                  </div>
                  <div>
                    <label style={label} htmlFor="enote">Коментар</label>
                    <input id="enote" type="text" value={edit.note} onChange={(e) => setEdit((d) => ({ ...d, note: e.target.value }))} placeholder="необов'язково" />
                  </div>
                </div>

                {editErrors.length > 0 && (
                  <div role="alert" style={{ marginTop: 14, background: C.stopSoft, border: "1px solid #E2BCC6", borderRadius: 8, padding: "12px 14px", color: C.stop }}>
                    <ul style={{ margin: 0, paddingLeft: 18 }}>{editErrors.map((e, i) => <li key={i}>{e}</li>)}</ul>
                  </div>
                )}

                <div style={{ display: "flex", gap: 12, marginTop: 20, flexWrap: "wrap", alignItems: "center" }}>
                  <button onClick={saveEdit} style={{ ...addBtn, background: C.signal, fontWeight: 600, padding: "12px 22px" }}>Зберегти зміни</button>
                  <button className="ghost" onClick={() => { setEditId(null); setEdit(null); }}>Скасувати</button>
                  <span style={{ color: C.muted, fontSize: 12.5 }}>Правку буде видно в журналі й підписано вашим ім'ям.</span>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {toast && (
        <div role="status" style={{ position: "fixed", left: "50%", transform: "translateX(-50%)", bottom: 24,
          background: C.ink, color: "#fff", padding: "12px 18px", borderRadius: 8, boxShadow: "0 8px 24px rgba(20,30,56,.24)", maxWidth: "90vw", zIndex: 30 }}>{toast}</div>
      )}
    </div>
  );
}

/* ─── КОРИСТУВАЧІ (лише адміністратор) ──────────────────────────────────
Облікові записи живуть окремо від спільного стану: паролі зберігаються
на сервері у вигляді хешу й ніколи не потрапляють у /api/state. Ім'я тут
має точно збігатися з «Відповідальний за %» у команді — за ним сервер
вирішує, яку команду людина бачить. ───────────────────────────────────── */
function UsersBook({ token, me }) {
  const [users, setUsers] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [secret, setSecret] = useState(null);
  const [form, setForm] = useState({ username: "", displayName: "", password: "", role: "owner" });
  const [bulk, setBulk] = useState(null); // текст «Ім'я Прізвище | логін»
  const [bulkOut, setBulkOut] = useState(null);

  const card = { background: C.surface, border: "1px solid " + C.line, borderRadius: 10, boxShadow: "0 1px 2px rgba(15,23,42,.04)" };
  const label = { fontSize: 12, fontWeight: 600, color: C.muted, marginBottom: 6, display: "block" };
  const addBtn = { cursor: "pointer", background: C.signal, color: "#fff", border: "none", borderRadius: 8, padding: "9px 16px", fontWeight: 600, whiteSpace: "nowrap" };

  async function call(method, body, query) {
    const res = await fetch("/api/admin/users" + (query || ""), {
      method,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
    return data;
  }
  async function load() {
    setBusy(true);
    setError("");
    try {
      setUsers((await call("GET")).users || []);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    load();
  }, []);

  async function create() {
    setError("");
    setSecret(null);
    try {
      const d = await call("POST", form);
      setSecret({ username: d.user.username, displayName: d.user.displayName, password: d.password });
      setForm({ username: "", displayName: "", password: "", role: "owner" });
      load();
    } catch (e) {
      setError(e.message);
    }
  }
  // Транслітерація (КМУ 2010, спрощено) для логіну за замовчуванням: ім'я.прізвище.
  const TR = { а: "a", б: "b", в: "v", г: "h", ґ: "g", д: "d", е: "e", є: "ie", ж: "zh", з: "z", и: "y", і: "i", ї: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ь: "", ю: "iu", я: "ia", "'": "", "ʼ": "", "’": "" };
  const translit = (t) => String(t).toLowerCase().split("").map((ch) => (ch in TR ? TR[ch] : ch)).join("").replace(/[^a-z0-9]+/g, ".").replace(/^\.+|\.+$/g, "");
  async function createBulk() {
    setError(""); setSecret(null); setBulkOut(null);
    const lines = String(bulk || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const out = [];
    for (const line of lines) {
      const [nameRaw, loginRaw] = line.split("|").map((x) => x.trim());
      const displayName = (nameRaw || "").replace(/\s+/g, " ");
      const username = (loginRaw || translit(displayName.split(" ").join(" "))).toLowerCase();
      try {
        const d = await call("POST", { username, displayName, role: "pm" });
        out.push({ displayName, username: d.user.username, password: d.password, ok: true });
      } catch (e) {
        out.push({ displayName, username, ok: false, error: e.message });
      }
    }
    setBulkOut(out);
    load();
  }
  async function patch(username, body, confirmText) {
    if (confirmText && !window.confirm(confirmText)) return;
    setError("");
    setSecret(null);
    try {
      const d = await call("PATCH", { username, ...body });
      if (d.password) setSecret({ username: d.user.username, displayName: d.user.displayName, password: d.password });
      load();
    } catch (e) {
      setError(e.message);
    }
  }
  async function remove(u) {
    if (!window.confirm("Видалити обліковий запис «" + u.displayName + "» (" + u.username + ")? Увійти під ним більше не вийде.")) return;
    setError("");
    setSecret(null);
    try {
      await call("DELETE", null, "?username=" + encodeURIComponent(u.username));
      load();
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <section style={{ ...card, overflow: "hidden" }}>
      <div style={{ padding: "16px 18px", borderBottom: "1px solid " + C.lineSoft }}>
        <h2 style={{ margin: 0, fontFamily: SERIF, fontSize: 17, fontWeight: 600 }}>Користувачі й ролі</h2>
        <p style={{ margin: "4px 0 0", color: C.muted, fontSize: 12.5 }}>
          <b>Адміністратор</b> бачить і править усе. <b>HRD</b> веде табель своєї команди й проводить переведення (правити може лише свої).{" "}
          <b>Відповідальний</b> бачить лише команду, де його ім'я стоїть у полі «Відповідальний за %» (Довідник → Налаштування),
          вносить відсотки й подає період. Чужі команди сервер їм не віддає.
        </p>
      </div>

      {error && (
        <p role="alert" style={{ margin: "14px 18px 0", background: C.stopSoft, borderRadius: 8, padding: "10px 12px", color: C.stop }}>
          {error}
        </p>
      )}
      <div style={{ margin: "14px 18px 0" }}>
        <button className="ghost" onClick={() => { setBulk(bulk == null ? "" : null); setBulkOut(null); }}>Створити PM списком</button>
        {bulk != null && (
          <div style={{ marginTop: 10, display: "grid", gap: 8 }}>
            <p style={{ margin: 0, color: C.muted, fontSize: 12.5 }}>
              Кожен рядок: <b>Ім'я Прізвище | логін</b> (логін можна пропустити — буде ім'я.прізвище латиницею). Роль — PM, пароль створюється автоматично.
              Ім'я має збігатися з тим, що стоїть у полі «PM, який погоджує».
            </p>
            <textarea value={bulk} onChange={(e) => setBulk(e.target.value)} rows={8} aria-label="Список PM"
              style={{ width: "100%", boxSizing: "border-box", font: "inherit", padding: "10px 12px", border: "1px solid " + C.line, borderRadius: 8 }} />
            <div><button style={addBtn} disabled={!String(bulk).trim()} onClick={createBulk}>Створити облікові записи</button></div>
          </div>
        )}
        {bulkOut && (
          <div role="status" style={{ marginTop: 12, background: C.warnSoft, border: "1px solid #FED7AA", borderRadius: 8, padding: "12px 14px" }}>
            <div style={{ fontWeight: 600 }}>Створено {bulkOut.filter((r) => r.ok).length} з {bulkOut.length}</div>
            <pre className="num" style={{ margin: "8px 0 0", whiteSpace: "pre-wrap", font: "inherit", userSelect: "all" }}>
              {bulkOut.map((r) => (r.ok ? r.displayName + "\t" + r.username + "\t" + r.password : r.displayName + "\t— не створено: " + r.error)).join("\n")}
            </pre>
            <div style={{ color: C.warn, fontSize: 12.5, marginTop: 6 }}>
              Скопіюйте таблицю й передайте логіни й паролі кожному особисто. Пізніше паролі не побачити — лише скинути.
            </div>
          </div>
        )}
      </div>
      {secret && (
        <div
          role="status"
          style={{ margin: "14px 18px 0", background: C.warnSoft, border: "1px solid #FED7AA", borderRadius: 8, padding: "12px 14px", color: C.ink }}
        >
          <div style={{ fontWeight: 600 }}>Пароль для {secret.displayName}</div>
          <div className="num" style={{ marginTop: 6, fontSize: 15 }}>
            логін: <b>{secret.username}</b> · пароль: <b style={{ userSelect: "all" }}>{secret.password}</b>
          </div>
          <div style={{ color: C.warn, fontSize: 12.5, marginTop: 6 }}>
            Скопіюйте й передайте людині особисто. Після закриття цієї вкладки пароль більше ніде не побачити — лише скинути.
          </div>
        </div>
      )}

      <div style={{ overflowX: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>Логін</th>
              <th>Ім'я (як у «Відповідальний за %»)</th>
              <th style={{ width: 190 }}>Роль</th>
              <th style={{ width: 240 }} />
            </tr>
          </thead>
          <tbody>
            {busy && !users.length && (
              <tr>
                <td colSpan={4} style={{ color: C.muted }}>
                  Завантажуємо…
                </td>
              </tr>
            )}
            {!busy && !users.length && (
              <tr>
                <td colSpan={4} style={{ color: C.muted }}>
                  Облікових записів ще немає.
                </td>
              </tr>
            )}
            {users.map((u) => {
              const self = me && me.username === u.username;
              return (
                <tr key={u.username}>
                  <td className="num">
                    {u.username}
                    {self && <span style={{ color: C.muted }}> (ви)</span>}
                  </td>
                  <td>
                    <TextCell value={u.displayName} aria={"Ім'я " + u.username} onCommit={(v) => patch(u.username, { displayName: v })} />
                  </td>
                  <td>
                    <select
                      value={roleOf(u)}
                      disabled={self}
                      title={self ? "Власну роль змінює інший адміністратор" : "Змінити роль"}
                      aria-label={"Роль " + u.displayName}
                      onChange={(e) => {
                        const r = e.target.value;
                        patch(u.username, { role: r }, "Змінити роль «" + u.displayName + "» на «" + ROLE_LABEL[r] + "»?" +
                          (r === "admin" ? " Адміністратор бачить і править усе." : r === "hrd" ? " HRD проводитиме переведення й вестиме табель своєї команди."
                            : r === "accountant" ? " Бухгалтер вестиме відомості ЗП з ІПН (розподіл, юрособи, Штат/Гіг, довідник FPV) і довідник співробітників: додавати людей, правити ім'я, посаду, команду й стартовий проєкт."
                            : r === "pm" ? " PM погоджуватиме переведення своїх проєктів, вноситиме факт (години) по людях, яких приймає його проєкт, і підтверджуватиме факт по своїх людях. Його ім'я має стояти в полі «PM, який погоджує» проєкту (PM може бути кілька, через «;»)." : ""));
                      }}
                      style={{ padding: "6px 8px", minWidth: 170 }}
                    >
                      <option value="owner">відповідальний</option>
                      <option value="hrd">HRD</option>
                      <option value="accountant">бухгалтер</option>
                      <option value="pm">PM</option>
                      <option value="admin">адміністратор</option>
                    </select>
                  </td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    <button
                      className="link"
                      style={{ marginRight: 14 }}
                      onClick={() =>
                        patch(u.username, { resetPassword: true }, "Згенерувати новий пароль для «" + u.displayName + "»? Старий перестане діяти.")
                      }
                    >
                      Скинути пароль
                    </button>
                    {!self && (
                      <button className="link" style={{ color: C.stop }} onClick={() => remove(u)}>
                        Видалити
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div style={{ padding: "16px 18px", borderTop: "1px solid " + C.lineSoft, background: "#F7F9FC" }}>
        <h3 style={{ margin: "0 0 10px", fontSize: 15, fontWeight: 600 }}>Додати користувача</h3>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10, alignItems: "end" }}>
          <div>
            <label style={label} htmlFor="nu-login">
              Логін
            </label>
            <input
              id="nu-login"
              type="text"
              value={form.username}
              placeholder="напр. taras.mamai"
              onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))}
            />
          </div>
          <div>
            <label style={label} htmlFor="nu-name">
              Ім'я та прізвище
            </label>
            <input
              id="nu-name"
              type="text"
              value={form.displayName}
              placeholder="Тарас Мамай"
              onChange={(e) => setForm((f) => ({ ...f, displayName: e.target.value }))}
            />
          </div>
          <div>
            <label style={label} htmlFor="nu-pwd">
              Пароль (порожньо — згенерувати)
            </label>
            <input
              id="nu-pwd"
              type="text"
              value={form.password}
              placeholder="щонайменше 8 символів"
              onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
            />
          </div>
          <div>
            <label style={label} htmlFor="nu-role">
              Роль
            </label>
            <select id="nu-role" value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))} style={{ marginBottom: 8 }}>
              <option value="owner">відповідальний</option>
              <option value="hrd">HRD</option>
                      <option value="accountant">бухгалтер</option>
              <option value="pm">PM</option>
              <option value="admin">адміністратор</option>
            </select>
            <button style={{ ...addBtn, width: "100%" }} onClick={create}>
              Створити
            </button>
          </div>
        </div>
        <p style={{ margin: "10px 0 0", color: C.muted, fontSize: 12.5 }}>
          Логін — латиницею, 3–32 символи (літери, цифри, крапка, дефіс, підкреслення). Щоб відповідальний побачив команду, впишіть це саме ім'я в
          «Довідник → Налаштування → Відповідальний за %».
        </p>
      </div>
    </section>
  );
}
