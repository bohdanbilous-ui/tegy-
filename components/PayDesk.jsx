"use client";
/* Відомості ЗП: теги для зарплати всіх людей, окремі відомості на кожну
   пару «юрособа × Штат/Гіг» і вивантаження в Google Таблицю.
   Звідки береться розподіл людини (за порядком):
     1) «тег як у …» — брати результат іншої людини;
     2) табель / звіт годин / коригування фін. обліку за період;
     3) фіксований розподіл (вручну або з файлу); фікс. «з файлу» поступається переведенню,
        яке діє в періоді (введений вручну — ні);
     4) розподіл за довідником і переведеннями.
   FPV — окремий довідник людей поза PeopleForce; за замовчуванням fpv-100. */
import React, { useState, useEffect, useMemo, useRef } from "react";
import * as XLSX from "xlsx";
import { withOvertime, workHours } from "../lib/overtime";
import Info from "./Info";
import { reconCall } from "./ReconDesk";
import PayDashboard from "./PayDashboard";

const C = {
  paper: "#F5F7FB", surface: "#FFFFFF", ink: "#0F172A", ink2: "#334155",
  muted: "#64748B", line: "#DDE3EC", lineSoft: "#EEF2F6",
  signal: "#2563EB", signalSoft: "#EFF6FF", plan: "#4F46E5", planSoft: "#EEF2FF",
  warn: "#B45309", warnSoft: "#FFF7ED", stop: "#B91C1C", stopSoft: "#FEF2F2",
};
const SERIF = '"Inter",ui-sans-serif,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif';
const MONTHS = ["Січень","Лютий","Березень","Квітень","Травень","Червень","Липень","Серпень","Вересень","Жовтень","Листопад","Грудень"];
const MONTHS_GEN = ["січня","лютого","березня","квітня","травня","червня","липня","серпня","вересня","жовтня","листопада","грудня"];
const pad = (n) => String(n).padStart(2, "0");
const lastDay = (y, m) => new Date(y, m, 0).getDate();
const plural = (n, a, b, c) => { const m = n % 100; if (m > 10 && m < 20) return c; const k = n % 10; return k === 1 ? a : k > 1 && k < 5 ? b : c; };
const low = (s) => String(s || "").trim().toLowerCase();

export const DEFAULT_TPL = {
  staff: "Виплата заробітної плати за {половину} {місяця} {рік} року. Податки сплачено згідно пільг за наявності статусу резидента Дія.Сіті {тег}",
  gig: "Оплата винагороди згідно укладеного гіг-контракту за {мм}/{рік}. Податки сплачено повністю з пільгами згідно статусу резидента Дія.Сіті {тег}",
};
const TYPE_KEY = { "Штат": "staff", "Гіг": "gig" };

/* «cbx-80, cbx_pos-15» → [{ code, pct }]. */
export function parseFixed(str) {
  const parts = [], bad = [];
  String(str || "").replace(/[{}]/g, "").replace(/^prd:/i, "").split(/[,;]+/).map((x) => x.trim()).filter(Boolean).forEach((tok) => {
    const m = tok.match(/^([a-z_]+)\s*[-:\s]\s*(\d+(?:[.,]\d+)?)\s*%?$/i);
    if (!m) { bad.push(tok); return; }
    const code = m[1].toLowerCase(), pct = Number(m[2].replace(",", "."));
    const same = parts.find((p) => p.code === code);
    if (same) same.pct += pct; else parts.push({ code, pct });
  });
  return { parts: parts.filter((p) => p.pct > 0), bad };
}
const partsText = (parts) => parts.map((p) => p.code + "-" + p.pct).join(",");
// ПІБ для відомості: вручну → з файлу «Теги ЗП» → з PeopleForce (якщо там є по батькові) → як у довіднику.
const words3 = (s) => String(s || "").trim().split(/\s+/).filter(Boolean).length >= 3;
export const fioOf = (e) => e.payFio || e.fileFio || (words3(e.pfFio) ? e.pfFio : "") || e.pfFio || e.name;
const nameWords = (s) => low(s).replace(/[ʼ'’`]/g, "").replace(/[^a-zа-яіїєґ\s-]+/gi, " ").split(/[\s-]+/).filter((w) => w.length > 1);

function fillTpl(tpl, v) {
  return String(tpl || "")
    .replace(/\{половину\}/g, v.half === 1 ? "першу половину" : v.half === 2 ? "другу половину" : "")
    .replace(/\{половина\}/g, v.half === 1 ? "перша половина" : v.half === 2 ? "друга половина" : "")
    .replace(/\{місяця\}/g, MONTHS_GEN[v.m - 1]).replace(/\{місяць\}/g, MONTHS[v.m - 1].toLowerCase())
    .replace(/\{мм\}/g, pad(v.m)).replace(/\{рік\}/g, String(v.y))
    .replace(/\{ПІБ\}/g, v.name || "").replace(/\{тег\}/g, v.tag || "")
    .replace(/\s{2,}/g, " ").trim();
}

export default function PayDesk({ employees, setEmployees, fpv, setFpv, settings, setSettings, codes, codeList, spanCalculator, toParts, overtimeOf,
  token, setToast, pushLog, stamp, today, openCard, userName = "", canEdit = true, mode = "pay", onOpenBook }) {
  // mode: "pay" — відомості; "legal" — довідник юросіб; "fpv" — довідник FPV (обидва живуть у розділі «Довідник»).
  // canEdit=false — лише перегляд (зараз і адміністратор, і бухгалтер мають повні права у відомостях).
  const pay = settings.pay || {};
  const tpl = { ...DEFAULT_TPL, ...(pay.tpl || {}) };
  const staffSpan = pay.staffSpan || "half", gigSpan = pay.gigSpan || "month";
  const setPay = (patch) => setSettings((st) => ({ ...st, pay: { ...(st.pay || {}), ...patch } }));

  const [per, setPer] = useState(() => ({ y: +today.slice(0, 4), m: +today.slice(5, 7), half: +today.slice(8, 10) <= 15 ? 1 : 2 }));
  const [inn, setInn] = useState({});
  const [shownInn, setShownInn] = useState({});
  const [sheetReady, setSheetReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState("all");
  // Головний екран — панель готовності; «До відомостей» перемикає на таблицю.
  const [dash, setDash] = useState(true);
  const [pfInfo, setPfInfo] = useState(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(80);
  const [showTpl, setShowTpl] = useState(false);
  const [sel, setSel] = useState({});
  const [showAdv, setShowAdv] = useState(false);
  const [cmp, setCmp] = useState("off");
  const [showHist, setShowHist] = useState(false);
  const [sent, setSent] = useState(null);
  const [imp, setImp] = useState(null);
  const [newFpv, setNewFpv] = useState("");
  const fileRef = useRef(null);

  async function callPay(method, body, qs) {
    const res = await fetch("/api/pay" + (qs || ""), {
      method, cache: "no-store",
      headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || "HTTP " + res.status);
    return d;
  }
  useEffect(() => {
    callPay("GET").then((d) => { setInn(d.inn || {}); setSheetReady(!!d.ready); }).catch(() => {});
  }, [token]);

  const spanOf = (which, pp = per) => {
    const mk = pp.y + "-" + pad(pp.m), end = mk + "-" + pad(lastDay(pp.y, pp.m));
    if (which === "month") return { from: mk + "-01", to: end, half: 0 };
    return pp.half === 1 ? { from: mk + "-01", to: mk + "-15", half: 1 } : { from: mk + "-16", to: end, half: 2 };
  };
  const spansFor = (pp) => ({ staff: spanOf(staffSpan, pp), gig: spanOf(gigSpan, pp) });
  const spans = spansFor(per);
  const knownCodes = useMemo(() => new Set([...(codeList || []), ...Object.values(codes || {}).filter(Boolean)]), [codeList, codes]);
  // Довідник юросіб: з нього в кожному рядку обирається юрособа.
  const legalBook = useMemo(() => (pay.legals || []).map((x) => (typeof x === "string" ? { name: x } : { name: x.name || "" })).filter((x) => x.name),
    [pay.legals]);
  const legalNames = legalBook.map((x) => x.name);
  const setLegalBook = (list) => setPay({ legals: list });

  /* ─── розрахунок рядків відомостей ─── */
  const buildRows = (pp) => {
    const spans = spansFor(pp);
    const monthSpan = spanOf("month", pp);
    const calcs = { staff: spanCalculator(spans.staff.from, spans.staff.to), gig: spanCalculator(spans.gig.from, spans.gig.to),
      month: spanCalculator(monthSpan.from, monthSpan.to) };
    const list = [];
    employees.forEach((e) => {
      const type = e.payType || e.fileType || "";
      // Парттайм платимо раз на місяць: у відомості другої половини, з тегом за весь місяць.
      if (e.partTime && pp.half === 1) return;
      const sp = e.partTime ? monthSpan : spans[TYPE_KEY[type] || "staff"];
      if (e.hiredOn && e.hiredOn > sp.to) return;
      if (e.leftOn && e.leftOn < sp.from) return;
      const calc = (e.partTime ? calcs.month : calcs[TYPE_KEY[type] || "staff"])(e);
      const fixedStr = e.payFixed || e.fileFixed || "";
      let parts, source, notes = calc.notes;
      if (calc.kind === "облік" || calc.kind === "змішано") { parts = toParts(calc.alloc); source = "табель"; }
      // Переведення в цьому періоді переважає фіксований розподіл «з файлу» (але не введений вручну).
      else if (fixedStr && !(calc.transfer && !e.payFixed && calc.alloc.length)) { parts = parseFixed(fixedStr).parts.map((p) => ({ ...p, project: p.code })); source = e.payFixed ? "фікс." : "фікс. з файлу"; notes = []; }
      else { parts = toParts(calc.alloc); source = calc.kind === "довідник" ? (calc.transfer ? "довідник · переведення" : "довідник") : "—"; }
      list.push({
        id: e.id, kind: "emp", name: fioOf(e), short: e.name, type,
        typeAuto: e.fileType || "",
        legal: e.payLegal || "",
        like: e.payLike || "", off: !!e.payOff, fixed: e.payFixed || "", fileFixed: e.fileFixed || "",
        parts, source, notes, sp, pt: !!e.partTime, ...(() => { const o = overtimeOf ? overtimeOf(e.id, sp.from, sp.to) : { total: 0, by: [] }; return { ot: o.total, otBy: o.by }; })(),
      });
    });
    (fpv || []).filter((f) => f.active !== false).forEach((f) => {
      const type = f.type || "Гіг";
      const sp = spans[TYPE_KEY[type] || "gig"];
      const { parts } = parseFixed(f.fixed || "fpv-100");
      list.push({ id: f.id, kind: "fpv", name: f.name, short: f.name, type, typeAuto: "", legal: f.legal || "",
        like: "", off: false, fixed: f.fixed || "fpv-100", fileFixed: "", parts: parts.map((p) => ({ ...p, project: p.code })), source: "FPV", notes: [], sp, ot: 0, otBy: [] });
    });
    const byId = new Map(list.map((r) => [r.id, r]));
    const nameById = new Map([...list.map((r) => [r.id, r.short]), ...employees.map((e) => [e.id, e.name])]);
    list.forEach((r) => {
      if (!r.like) return;
      const t = byId.get(r.like);
      if (t && t.id !== r.id) { r.parts = t.parts; r.source = "як у " + t.short; r.notes = []; }
      else r.source = "як у — людину не знайдено";
    });
    // Овертайм зміщує тег: години проєктів = звичайний розподіл × норма + овертайм на проєкті.
    list.forEach((r) => {
      if (r.kind !== "emp" || !(r.ot > 0)) return;
      r.parts = withOvertime(r.parts, r.otBy, codes, workHours(r.sp.from, r.sp.to));
      r.source = (r.source && r.source !== "—" ? r.source + " + " : "") + "овертайм";
    });
    list.forEach((r) => {
      const sum = Math.round(r.parts.reduce((a, p) => a + p.pct, 0) * 100) / 100;
      const noCode = r.parts.filter((p) => !p.code).map((p) => p.project);
      const badCode = r.parts.filter((p) => p.code && !knownCodes.has(p.code)).map((p) => p.code);
      const prob = [];
      if (!r.type) prob.push("немає типу Штат/Гіг");
      if (!words3(r.name)) prob.push("ПІБ неповне — немає по батькові");
      if (!r.parts.length) prob.push("немає розподілу");
      if (noCode.length) prob.push("без коду: " + noCode.join(", "));
      if (badCode.length) prob.push("невідомий код: " + badCode.join(", "));
      if (r.parts.length && !noCode.length && sum !== 100) prob.push("сума " + sum + "%");
      if (!inn[r.id]) prob.push("немає ІПН");
      else {
        if (inn[r.id].bad) prob.push("ІПН: " + inn[r.id].bad);
        const twins = (inn[r.id].dupWith || []).filter((id) => { const o = byId.get(id); return !o || !o.off; }).map((id) => (nameById.get(id) || "")).filter(Boolean);
        if (twins.length) prob.push("ІПН збігається з: " + twins.join(", "));
      }
      if (!r.legal) prob.push("немає юрособи");
      else if (legalBook.length && !legalNames.includes(r.legal)) prob.push("юрособи «" + r.legal + "» немає в довіднику");
      r.tagBody = r.parts.filter((p) => p.code).map((p) => p.code + "-" + p.pct).join(",");
      r.tag = r.tagBody ? "{prd:" + r.tagBody + "}" : "";
      r.problems = prob;
      r.key = (r.legal || "без юрособи") + " · " + (r.type || "без типу");
      r.purpose = r.tag ? fillTpl(tpl[TYPE_KEY[r.type] || "staff"], { half: r.sp.half, m: pp.m, y: pp.y, name: r.name, tag: r.tag }) : "";
    });
    return list.sort((a, b) => a.name.localeCompare(b.name, "uk"));
  };
  const rowsDeps = [employees, fpv, per.y, per.m, per.half, staffSpan, gigSpan, codes, inn, knownCodes, tpl.staff, tpl.gig, spanCalculator, toParts, legalBook, overtimeOf];
  const rows = useMemo(() => buildRows(per), rowsDeps);

  const included = rows.filter((r) => !r.off);
  const statements = useMemo(() => {
    const m = new Map();
    included.forEach((r) => { if (!m.has(r.key)) m.set(r.key, { key: r.key, legal: r.legal, type: r.type, rows: [], bad: 0 }); const s = m.get(r.key); s.rows.push(r); if (r.problems.length) s.bad++; });
    return [...m.values()].sort((a, b) => (a.type || "я").localeCompare(b.type || "я", "uk") || (a.legal || "я").localeCompare(b.legal || "я", "uk"));
  }, [included]);
  const q = low(query);
  // Типи проблем: щоб бухгалтер бачив, що саме не готово, і одним кліком відфільтрував рядки.
  const ISSUES = [
    ["inn", "без ІПН", (t) => t === "немає ІПН"],
    ["innbad", "некоректний ІПН", (t) => t.startsWith("ІПН: ")],
    ["inndup", "дубль ІПН", (t) => t.startsWith("ІПН збігається")],
    ["legal", "без юрособи", (t) => t.startsWith("немає юрособи") || t.startsWith("юрособи «")],
    ["type", "без типу Штат/Гіг", (t) => t.startsWith("немає типу")],
    ["fio", "ПІБ неповний", (t) => t.startsWith("ПІБ")],
    ["alloc", "розподіл і коди", (t) => t.startsWith("немає розподілу") || t.startsWith("без коду") || t.startsWith("невідомий код") || t.startsWith("сума")],
  ];
  const issueCounts = ISSUES.map(([k, l, test]) => ({ k, l, n: included.filter((r) => r.problems.some(test)).length })).filter((x) => x.n);
  const issueTest = (k) => (ISSUES.find((x) => x[0] === k) || [])[2];
  const visible = rows.filter((r) => (view === "all" ? true : view.startsWith("issue:") ? !r.off && r.problems.some(issueTest(view.slice(6)) || (() => false)) : view === "ot" ? !r.off && r.ot > 0 : view === "bad" ? !r.off && r.problems.length : view === "off" ? r.off : view === "fpv" ? r.kind === "fpv" : !r.off && r.key === view)
    && (!q || low(r.name).includes(q) || low(r.short).includes(q) || low(r.tagBody).includes(q)));
  const badCount = included.filter((r) => r.problems.length).length;
  const perLabel = MONTHS[per.m - 1] + " " + per.y;
  const perKey = per.y + "-" + pad(per.m) + "-H" + per.half;
  // Відбиток відомості: якщо після затвердження щось змінилось (тег, тип, юрособа, склад) — затвердження застаріло.
  const fingerprint = useMemo(() => {
    const str = included.map((r) => r.id + "|" + r.type + "|" + r.legal + "|" + r.tag + "|" + (r.ot || 0) + (r.otBy || []).map((x) => x.project + x.hours).join(",")).sort().join("\n");
    let h = 5381; for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
    return String(h);
  }, [included]);
  // Звірка PM за цей період (лише для основної відомості). Якщо години за період завантажено, а якісь проєкти не підтверджені — затвердження потребує причини.
  const [recon, setRecon] = useState(null);
  useEffect(() => {
    if (mode !== "pay" || !token) return;
    let off = false;
    reconCall(token, "GET", null, perKey).then((x) => { if (!off) setRecon(x); }).catch(() => { if (!off) setRecon(null); });
    return () => { off = true; };
  }, [token, perKey, mode]);
  useEffect(() => {
    if (mode !== "pay" || !token) return;
    fetch("/api/peopleforce", { cache: "no-store", headers: { Authorization: "Bearer " + token } })
      .then((r) => (r.ok ? r.json() : null)).then((d) => setPfInfo(d)).catch(() => setPfInfo(null));
  }, [token, mode]);
  async function syncNow() {
    setSyncBusy(true);
    try {
      const r = await fetch("/api/peopleforce", { method: "POST", cache: "no-store", headers: { Authorization: "Bearer " + token } });
      const d = await r.json().catch(() => ({}));
      setPfInfo(d);
      setToast(d.last && d.last.ok ? "Дані співробітників оновлено." : "Синхронізація не вдалась: " + ((d.last && d.last.error) || "помилка"));
    } catch (e) { setToast("Синхронізація не вдалась: " + e.message); }
    finally { setSyncBusy(false); }
  }
  const reconLoaded = !!(recon && recon.hours);
  const reconOpen = reconLoaded ? recon.summary.filter((x) => x.state !== "confirmed") : [];
  const reconUnmatched = reconLoaded && recon.unmatched ? recon.unmatched.length : 0;
  const approval = (pay.approvals || {})[perKey];
  const stale = !!approval && approval.fp !== fingerprint;
  const fmtAt = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : pad(d.getDate()) + "." + pad(d.getMonth() + 1) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()); };
  const prevPer = useMemo(() => {
    if (cmp === "lastMonth") return per.m === 1 ? { y: per.y - 1, m: 12, half: per.half } : { ...per, m: per.m - 1 };
    if (per.half === 2) return { ...per, half: 1 };
    return per.m === 1 ? { y: per.y - 1, m: 12, half: 2 } : { ...per, m: per.m - 1, half: 2 };
  }, [per, cmp]);
  const prevLabel = MONTHS[prevPer.m - 1].toLowerCase() + " " + prevPer.y + (cmp === "lastMonth" ? "" : prevPer.half === 1 ? ", 01–15" : ", 16–" + lastDay(prevPer.y, prevPer.m));
  const diff = useMemo(() => {
    if (cmp === "off") return null;
    const prev = new Map(buildRows(prevPer).filter((r) => !r.off).map((r) => [r.id, r]));
    const cur = included;
    const curIds = new Set(cur.map((r) => r.id));
    const added = cur.filter((r) => !prev.has(r.id) && !r.pt);
    const gone = [...prev.values()].filter((r) => !curIds.has(r.id) && !r.pt);
    const changed = cur.filter((r) => prev.has(r.id) && (prev.get(r.id).tag !== r.tag || prev.get(r.id).legal !== r.legal || prev.get(r.id).type !== r.type))
      .map((r) => ({ r, was: prev.get(r.id) }));
    return { added, gone, changed };
  }, [cmp, prevPer, included, ...rowsDeps]);
  const spanText = (w) => (w === "month" ? "місяць" : per.half === 1 ? "01–15" : "16–" + lastDay(per.y, per.m));

  /* ─── правки ─── */
  const setEmp = (id, patch) => setEmployees((p) => p.map((x) => (x.id === id ? { ...x, ...patch, updatedAt: stamp() } : x)));
  const setF = (id, patch) => setFpv((p) => p.map((x) => (x.id === id ? { ...x, ...patch, updatedAt: stamp() } : x)));
  const edit = (r, patch) => (r.kind === "fpv" ? setF(r.id, patch) : setEmp(r.id, patch));
  const selRows = rows.filter((r) => sel[r.id]);
  const bulk = (patchOf) => { selRows.forEach((r) => edit(r, patchOf(r))); setToast("Змінено: " + selRows.length + " " + plural(selRows.length, "рядок", "рядки", "рядків") + "."); setSel({}); };
  const approve = () => {
    if (badCount || !included.length) return;
    let reason = "";
    if (reconOpen.length || reconUnmatched) {
      const v = window.prompt("Звірка PM не завершена" + (reconOpen.length ? " по проєктах: " + reconOpen.map((x) => x.project).join(", ") : "") + (reconUnmatched ? "; не віднесено до PM рядків годин: " + reconUnmatched : "") + ".\nЗатвердити відомості без неї? Вкажіть причину (обов'язково):");
      if (v === null) return;
      reason = v.trim();
      if (reason.length < 3) { setToast("Потрібна причина затвердження без звірки PM."); return; }
    }
    setPay({ approvals: { ...(pay.approvals || {}), [perKey]: { by: userName || "—", at: stamp(), fp: fingerprint, count: included.length, ...(reason ? { reason } : {}) } } });
    pushLog("затвердив відомості ЗП" + (reason ? " без повної звірки PM (" + reason + ")" : ""), perLabel + " · " + (per.half === 1 ? "01–15" : "16–" + lastDay(per.y, per.m)) + " · " + included.length + " людей");
  };
  const unapprove = () => {
    const next = { ...(pay.approvals || {}) }; delete next[perKey];
    setPay({ approvals: next });
    pushLog("зняв затвердження відомостей ЗП", perLabel + " · " + (per.half === 1 ? "01–15" : "16–" + lastDay(per.y, per.m)));
  };
  const likeId = (name) => { const n = low(name); if (!n) return ""; const r = rows.find((x) => low(x.name) === n || low(x.short) === n); return r ? r.id : null; };

  function askFio(r) {
    const v = window.prompt("ПІБ повністю для відомості (Прізвище Ім'я По батькові)." + (r.kind === "emp" ? "\nПорожньо — брати з файлу «Теги ЗП» чи PeopleForce." : ""), r.name);
    if (v === null) return;
    const t = v.trim().replace(/\s+/g, " ");
    if (r.kind === "fpv") { if (t) setF(r.id, { name: t }); return; }
    setEmp(r.id, { payFio: t });
  }
  async function revealInn(r) {
    if (shownInn[r.id]) return setShownInn((m) => { const n = { ...m }; delete n[r.id]; return n; });
    try { const d = await callPay("GET", null, "?id=" + encodeURIComponent(r.id)); setShownInn((m) => ({ ...m, [r.id]: d.inn || "—" })); }
    catch (e) { setToast("Не вдалося показати ІПН: " + e.message); }
  }
  async function askInn(r) {
    const v = window.prompt("ІПН для «" + r.name + "»" + (inn[r.id] ? " (зараз " + inn[r.id].m + ")" : "") + ".\nПорожньо — прибрати.", "");
    if (v === null) return;
    try {
      const d = await callPay("POST", { action: "inn", items: [{ id: r.id, inn: v.trim() }] });
      setInn(d.inn || {});
      const saved = (d.inn || {})[r.id];
      setToast(d.bad ? "ІПН не збережено: має бути 8–12 цифр або літер."
        : v.trim() && saved && saved.bad ? "ІПН збережено, але: " + saved.bad + "."
        : v.trim() && saved && saved.dupWith ? "ІПН збережено, але такий самий уже в іншої людини."
        : v.trim() ? "ІПН збережено." : "ІПН прибрано.");
    } catch (e) { setToast("Не вдалося зберегти ІПН: " + e.message); }
  }

  function addFpv() {
    const name = newFpv.trim();
    if (!name) return;
    if ((fpv || []).some((f) => low(f.name) === low(name))) return setToast("«" + name + "» уже є в довіднику FPV.");
    setFpv((p) => [...(p || []), { id: "fv" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name, type: "Штат", legal: "", fixed: "fpv-100", note: "", active: true, updatedAt: stamp() }]);
    setNewFpv("");
    pushLog("додав людину в довідник FPV", name);
  }

  /* ─── імпорт з таблиці «Теги ЗП» (аркуш «Співробітники») ─── */
  async function readFile(file) {
    try {
      const wb = /\.csv$/i.test(file.name) ? XLSX.read(await file.text(), { type: "string" }) : XLSX.read(await file.arrayBuffer(), { type: "array" });
      let best = null;
      for (const n of wb.SheetNames) {
        const aoa = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: "", raw: false });
        const hi = aoa.findIndex((r) => r.some((c) => /піб|прізвище|співробітник/i.test(String(c))) && r.some((c) => /розподіл|іпн|штат/i.test(String(c))));
        if (hi >= 0) { best = { name: n, head: aoa[hi].map(String), body: aoa.slice(hi + 1) }; if (/співробітник/i.test(n)) break; }
      }
      if (!best) return setToast("Не знайшов аркуша з колонками ПІБ, ІПН, Штат/Гіг і розподілом. Вивантажте аркуш «Співробітники».");
      const col = (re) => best.head.findIndex((h) => re.test(h));
      const cName = col(/піб|прізвище|співробітник/i), cInn = col(/іпн|рнокпп/i), cType = col(/штат|гіг|тип/i),
        cFix = col(/розподіл|тег/i), cNote = col(/примітк/i), cLegal = col(/юрособ|юр\.|компан|фоп|тов/i);
      const items = best.body.map((r) => ({
        name: String(r[cName] || "").trim(), inn: cInn >= 0 ? String(r[cInn] || "").trim() : "",
        type: cType >= 0 ? (/гіг/i.test(r[cType]) ? "Гіг" : /штат/i.test(r[cType]) ? "Штат" : "") : "",
        fixed: cFix >= 0 ? String(r[cFix] || "").trim() : "", note: cNote >= 0 ? String(r[cNote] || "").trim() : "",
        legal: cLegal >= 0 ? String(r[cLegal] || "").trim() : "",
      })).filter((x) => x.name);
      const isFpv = (x) => { const p = parseFixed(x.fixed).parts; return p.length > 0 && p.every((y) => y.code === "fpv"); };
      const words = employees.map((e) => ({ e, w: nameWords(e.name), f: low(e.pfFio) }));
      const findEmp = (name) => {
        const fw = nameWords(name);
        const hits = words.filter((x) => (x.f && x.f === low(name)) || (x.w.length > 1 && x.w.every((w) => fw.includes(w))));
        return hits.length === 1 ? hits[0].e : null;
      };
      const fp = [], emp = [], lost = [];
      items.forEach((x) => {
        if (isFpv(x)) fp.push({ ...x, old: (fpv || []).find((f) => low(f.name) === low(x.name)) || null });
        else { const e = findEmp(x.name); if (e) emp.push({ ...x, e }); else lost.push(x); }
      });
      setImp({ file: file.name, sheet: best.name, fp, emp, lost, withEmp: true, withInn: true });
    } catch (err) {
      setToast("Не вдалося прочитати файл: " + ((err && err.message) || "невідомий формат"));
    }
  }
  async function applyImport() {
    if (!imp) return;
    const now = stamp();
    const fpvIds = new Map();
    const next = [...(fpv || [])];
    imp.fp.forEach((x) => {
      const i = next.findIndex((f) => low(f.name) === low(x.name));
      const rec = { name: x.name, type: x.type || "Штат", fixed: parseFixed(x.fixed).parts.length ? x.fixed : "fpv-100", note: x.note, ...(x.legal ? { legal: x.legal } : {}), active: true, updatedAt: now };
      if (i >= 0) { next[i] = { ...next[i], ...rec }; fpvIds.set(x.name, next[i].id); }
      else { const id = "fv" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); next.push({ id, legal: "", ...rec }); fpvIds.set(x.name, id); }
    });
    setFpv(next);
    if (imp.withEmp) {
      const byId = new Map(imp.emp.map((x) => [x.e.id, x]));
      setEmployees((p) => p.map((e) => {
        const x = byId.get(e.id);
        if (!x) return e;
        return { ...e, fileFixed: parseFixed(x.fixed).parts.length ? x.fixed : e.fileFixed || "", fileType: x.type || e.fileType || "", fileFio: x.name || e.fileFio || "", updatedAt: now };
      }));
    }
    const innItems = [
      ...imp.fp.filter((x) => x.inn).map((x) => ({ id: fpvIds.get(x.name), inn: x.inn })),
      ...(imp.withInn ? imp.emp.filter((x) => x.inn).map((x) => ({ id: x.e.id, inn: x.inn })) : []),
    ].filter((x) => x.id);
    try {
      if (innItems.length) { const d = await callPay("POST", { action: "inn", items: innItems }); setInn(d.inn || {}); }
      setToast("Імпортовано: FPV " + imp.fp.length + (imp.withEmp ? ", співробітників " + imp.emp.length : "") + (innItems.length ? ", ІПН " + innItems.length : "") + ".");
      pushLog("імпортував дані для відомостей ЗП", imp.file + " · FPV " + imp.fp.length + ", співробітників " + imp.emp.length);
      setImp(null);
    } catch (e) { setToast("Люди імпортовані, але ІПН не збережено: " + e.message); }
  }

  /* ─── у Google Таблицю ─── */
  async function send() {
    if (!statements.length) return setToast("Немає кого вивантажувати за " + perLabel + ".");
    const msg = "Записати в Google Таблицю " + statements.length + " " + plural(statements.length, "відомість", "відомості", "відомостей") + " за " + perLabel +
      " (" + included.length + " " + plural(included.length, "людина", "людини", "людей") + ")?" +
      (badCount ? "\n\nУ " + badCount + " " + plural(badCount, "рядку", "рядках", "рядках") + " є проблеми — вони підуть зі статусом, щоб їх було видно в таблиці." : "") +
      (approval && !stale ? "" : "\n\n⚠ Відомості " + (stale ? "змінились після затвердження." : "ще не затверджені.")) +
      "\n\nВкладки цих відомостей у таблиці буде повністю перезаписано.";
    if (!window.confirm(msg)) return;
    // Форма — як «Результат ШТАТ / ГІГ» у таблиці «Теги ЗП»: ті самі 7 колонок, окремо на кожну юрособу.
    const hasOt = included.some((r) => r.ot > 0);
    const header = ["Співробітник", "ІПН", "Тип", "Годин", "Розподіл по БЮ", "Тег", "Призначення платежу", ...(hasOt ? ["Овертайм, год", "Овертайм по проєктах"] : [])];
    const srcLabel = (r) => (r.kind === "fpv" || r.source.startsWith("фікс") ? "фікс." : r.source === "—" ? "" : r.source);
    const tabs = statements.map((s) => ({
      name: "Результат " + (s.type === "Гіг" ? "ГІГ" : s.type === "Штат" ? "ШТАТ" : "без типу") + " · " + (s.legal || "без юрособи"),
      header,
      rows: s.rows.map((r) => ({ id: r.id, cells: [r.name, "{{ІПН}}", r.type, "--", r.tagBody ? (srcLabel(r) ? srcLabel(r) + ": " : "") + r.tagBody : "", r.tag, r.purpose, ...(hasOt ? [r.ot > 0 ? r.ot : "", r.ot > 0 ? r.otBy.map((x) => x.project + " " + x.hours).join("; ") : ""] : [])] })),
    }));
    // Окрема вкладка лише з тими, хто має овертайм, — щоб бухгалтер його не пропустив.
    const otRows = included.filter((r) => r.ot > 0);
    if (otRows.length) {
      tabs.push({
        name: "Овертайм",
        header: ["Співробітник", "ІПН", "Тип", "Юрособа", "Проєкт", "Код проєкту", "Овертайм, год", "Усього овертайму, год", "Тег (основний)", "Період"],
        rows: otRows.flatMap((r) => r.otBy.map((x, i) => ({ id: r.id, cells: [r.name, "{{ІПН}}", r.type, r.legal, x.project, codes[x.project] || "", x.hours, i === 0 ? r.ot : "", r.tag, perLabel + " · " + (r.sp.half === 0 ? "місяць" : r.sp.half === 1 ? "01–15" : "16–" + lastDay(per.y, per.m))] }))),
      });
    }
    // Окрема вкладка з тим, що треба виправити, — щоб у самих відомостях форма лишалась як була.
    const bad = included.filter((r) => r.problems.length);
    tabs.push({
      name: "Перевірка",
      header: ["Співробітник", "Відомість", "Що не так"],
      rows: bad.length ? bad.map((r) => ({ id: r.id, cells: [r.name, r.key, r.problems.join("; ")] })) : [{ id: "", cells: ["Усе гаразд — проблем немає.", "", ""] }],
    });
    setBusy(true);
    try {
      const d = await callPay("POST", { action: "send", period: perLabel + " · Штат: " + spanText(staffSpan) + " · Гіг: " + spanText(gigSpan), tabs });
      setSent({ at: new Date().toISOString(), ...d, tabs: statements.length, count: included.length, bad: badCount });
      setPay({ sends: [{ at: stamp(), by: userName || "—", key: perKey, label: perLabel + " · " + (per.half === 1 ? "01–15" : "16–" + lastDay(per.y, per.m)), tabs: statements.length, count: included.length, bad: badCount, approved: !!approval && !stale, url: d.url || "" }, ...(pay.sends || [])].slice(0, 40) });
      setToast("Записано: " + statements.length + " " + plural(statements.length, "відомість", "відомості", "відомостей") + (d.noInn ? " · без ІПН: " + d.noInn : "") + ".");
      pushLog("вивантажив відомості ЗП у Google Таблицю", perLabel + " · " + statements.length + " відомостей, " + included.length + " людей");
    } catch (e) { setToast("Не вийшло записати: " + e.message); }
    finally { setBusy(false); }
  }

  /* ─── вигляд ─── */
  const card = { background: C.surface, border: "1px solid " + C.line, borderRadius: 10, boxShadow: "0 1px 2px rgba(15,23,42,.04)" };
  const btn = (on) => ({ cursor: on ? "pointer" : "default", padding: "8px 14px", borderRadius: 8, fontWeight: 500, border: "1px solid " + (on ? C.line : C.lineSoft), background: C.surface, color: on ? C.ink2 : C.muted });
  const chip = (on) => ({ cursor: "pointer", whiteSpace: "nowrap", borderRadius: 16, padding: "5px 12px", fontSize: 12.5,
    border: "1px solid " + (on ? C.ink : C.line), background: on ? C.ink : C.surface, color: on ? "#fff" : C.ink2 });
  const small = { fontSize: 11.5, color: C.muted };

  return (
    <div style={{ display: "grid", gap: 20 }}>
      <datalist id="pay-people">{rows.map((r) => <option key={r.id} value={r.name} />)}</datalist>

      {mode === "pay" && dash && (
        <PayDashboard per={per} setPer={setPer} lastDay={lastDay} included={included} statements={statements}
          issues={ISSUES.map(([k, l, test]) => ({ k, l, rows: included.filter((r) => r.problems.some(test)) })).filter((x) => x.rows.length)}
          approval={approval} stale={stale} canEdit={canEdit} reconLoaded={reconLoaded} reconOpen={reconOpen} reconUnmatched={reconUnmatched}
          lastSend={(pay.sends || []).find((x) => x.key === perKey) || null} perKey={perKey}
          pfInfo={pfInfo} onSync={pfInfo ? syncNow : null} syncBusy={syncBusy} isAdmin={!!pfInfo}
          halfText={per.half === 1 ? "01–15" : "16–" + lastDay(per.y, per.m)}
          onGo={(v) => { setView(v); setDash(false); }} />
      )}
      {mode === "pay" && !dash && (<>
      <div><button className="ghost" onClick={() => setDash(true)}>← Панель готовності</button></div>
      <section style={{ ...card, padding: "16px 20px" }}>
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ fontWeight: 600, color: C.ink2 }}>Період</span>
          <div style={{ display: "flex", gap: 6, alignItems: "center", marginLeft: 8 }}>
            <button className="ghost" aria-label="Попередній місяць" onClick={() => setPer((p) => { const i = p.y * 12 + p.m - 2; return { ...p, y: Math.floor(i / 12), m: (i % 12) + 1 }; })}>←</button>
            <span className="num" style={{ fontWeight: 600, minWidth: 130, textAlign: "center" }}>{perLabel}</span>
            <button className="ghost" aria-label="Наступний місяць" onClick={() => setPer((p) => { const i = p.y * 12 + p.m; return { ...p, y: Math.floor(i / 12), m: (i % 12) + 1 }; })}>→</button>
          </div>
          <select value={per.half} onChange={(e) => setPer((p) => ({ ...p, half: +e.target.value }))} aria-label="Половина місяця" style={{ width: "auto" }}>
            <option value={1}>перша половина (01–15)</option>
            <option value={2}>друга половина (16–{lastDay(per.y, per.m)})</option>
          </select>
          <button onClick={() => setShowTpl((v) => !v)} style={{ ...btn(true), marginLeft: "auto" }}>Налаштування</button>
          <button onClick={send} disabled={!sheetReady || busy || !statements.length}
            title={sheetReady ? "Записати всі відомості в Google Таблицю — кожна окремою вкладкою" : "Не задано PAY_SHEET_URL у Vercel"}
            style={{ ...btn(sheetReady && !busy), background: sheetReady && !busy ? C.signalSoft : C.surface, color: sheetReady && !busy ? C.signal : C.muted }}>
            {busy ? "Записую…" : "У Google Таблицю"}
          </button>
        </div>
        <Info>
          Теги Штату — за {spanText(staffSpan)}, Гігу — за {spanText(gigSpan)}. Розподіл: «тег як у …» → табель / звіт годин / коригування → фіксований → довідник.
          Юрособа, Штат/Гіг і ІПН задаються тут (або імпортом з таблиці «Теги ЗП»); ПІБ повністю приходить із PeopleForce.
          {onOpenBook && <> Довідники: <button className="link" onClick={() => onOpenBook("legal")}>юрособи</button>, <button className="link" onClick={() => onOpenBook("fpv")}>FPV та імпорт</button>.</>}
        </Info>
        {!sheetReady && (
          <p style={{ margin: "10px 0 0", background: C.warnSoft, borderRadius: 8, padding: "10px 14px", color: C.ink2, fontSize: 12.5 }}>
            Google Таблицю не підключено: встановіть скрипт з <b>apps-script/vidomosti.gs</b> у таблицю відомостей і задайте у Vercel <b>PAY_SHEET_URL</b>, потім Redeploy.
          </p>
        )}
        {sent && (
          <p style={{ margin: "10px 0 0", background: C.signalSoft, borderRadius: 8, padding: "10px 14px", color: C.signal, fontSize: 12.5 }}>
            Записано {sent.tabs} {plural(sent.tabs, "відомість", "відомості", "відомостей")} ({sent.count} людей){sent.noInn ? ", без ІПН: " + sent.noInn : ""}{sent.bad ? ", з проблемами: " + sent.bad + " — див. вкладку «Перевірка»" : ""}.
            {sent.url && <> <a href={sent.url} target="_blank" rel="noreferrer" style={{ color: C.signal }}>Відкрити таблицю</a></>}
          </p>
        )}
        {showTpl && (
          <div style={{ marginTop: 14, display: "grid", gap: 12, background: "#F8FAFC", border: "1px solid " + C.lineSoft, borderRadius: 8, padding: "14px 16px" }}>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
              <label style={{ fontSize: 12.5 }}>Теги Штату за{" "}
                <select value={staffSpan} onChange={(e) => setPay({ staffSpan: e.target.value })} style={{ width: "auto" }}>
                  <option value="half">половину місяця</option><option value="month">увесь місяць</option>
                </select>
              </label>
              <label style={{ fontSize: 12.5 }}>Теги Гігу за{" "}
                <select value={gigSpan} onChange={(e) => setPay({ gigSpan: e.target.value })} style={{ width: "auto" }}>
                  <option value="month">увесь місяць</option><option value="half">половину місяця</option>
                </select>
              </label>
            </div>
            {[["staff", "Призначення платежу — Штат"], ["gig", "Призначення платежу — Гіг"]].map(([k, l]) => (
              <div key={k}>
                <label style={{ fontSize: 12.5, fontWeight: 600, color: C.ink2 }}>{l}</label>
                <textarea value={tpl[k]} rows={3} style={{ width: "100%", marginTop: 4, fontFamily: "inherit", fontSize: 13 }}
                  onChange={(e) => setPay({ tpl: { ...tpl, [k]: e.target.value } })} />
                <div style={small}>Приклад: {fillTpl(tpl[k], { half: spans[k].half, m: per.m, y: per.y, name: "Прізвище Ім'я", tag: "{prd:cbx-80,cbx_pos-20}" })}</div>
              </div>
            ))}
            <div style={small}>Підстановки: {"{половину}"} (першу/другу половину), {"{місяця}"} (вересня), {"{місяць}"} (вересень), {"{мм}"} (09), {"{рік}"}, {"{ПІБ}"}, {"{тег}"}.
              {" "}<button className="link" onClick={() => setPay({ tpl: DEFAULT_TPL })}>повернути стандартні</button></div>
          </div>
        )}
      </section>

      <section style={{ ...card, padding: "14px 20px", borderColor: badCount ? "#FED7AA" : "#BBF7D0" }}>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ fontWeight: 600, color: badCount ? C.warn : "#15803D" }}>
            {included.length === 0 ? "Немає кого вивантажувати" : badCount ? "Не готово: " + badCount + " з " + included.length + " " + plural(included.length, "рядка", "рядків", "рядків") : "Усе готово до вивантаження · " + included.length + " " + plural(included.length, "людина", "людини", "людей")}
          </span>
          {issueCounts.map((x) => (
            <button key={x.k} onClick={() => setView(view === "issue:" + x.k ? "all" : "issue:" + x.k)}
              style={{ cursor: "pointer", borderRadius: 16, padding: "4px 11px", fontSize: 12.5, border: "1px solid " + (view === "issue:" + x.k ? C.warn : "#FED7AA"),
                background: view === "issue:" + x.k ? C.warn : C.warnSoft, color: view === "issue:" + x.k ? "#fff" : C.warn }}>
              {x.l} · {x.n}
            </button>
          ))}
          <span style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            {approval ? (
              <>
                <span style={{ fontSize: 12.5, color: stale ? C.warn : "#15803D", fontWeight: 600 }}>
                  {stale ? "Затверджено, але далі змінилось" : "✓ Затверджено"} · {approval.by}, {fmtAt(approval.at)}
                </span>
                {approval.reason && <span style={{ fontSize: 12.5, color: C.warn }}>без повної звірки PM: «{approval.reason}»</span>}
                {stale && canEdit && <button className="ghost" disabled={!!badCount} onClick={approve}>Затвердити знову</button>}
                {canEdit && <button className="link" style={{ fontSize: 12.5 }} onClick={unapprove}>зняти</button>}
              </>
            ) : canEdit && (
              <button className="ghost" disabled={!!badCount || !included.length} onClick={approve}
                title={badCount ? "Спершу виправте проблеми" : "Зафіксувати, що відомості перевірено"}>Затвердити відомості</button>
            )}
          </span>
        </div>
        {mode === "pay" && recon && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8, fontSize: 12.5 }}>
            {!reconLoaded ? (
              <span style={{ color: C.muted }}>Звірка PM за цей період не проводилась (годин із трекерів немає).</span>
            ) : !reconOpen.length ? (
              <span style={{ color: "#15803D", fontWeight: 600 }}>✓ Звірку PM підтверджено по всіх проєктах ({recon.summary.length})</span>
            ) : (
              <>
                <span style={{ color: C.warn, fontWeight: 600 }}>Звірка PM: підтверджено {recon.summary.length - reconOpen.length} з {recon.summary.length} проєктів. Чекаємо:</span>
                {reconOpen.map((x) => (
                  <span key={x.project} title={x.state === "stale" ? "Підтвердження застаріло — цифри змінились" : x.open ? "Відхилень без рішення: " + x.open : "Готово, PM ще не підтвердив"}
                    style={{ borderRadius: 16, padding: "2px 10px", border: "1px solid #FED7AA", background: C.warnSoft, color: C.warn }}>
                    {x.project}{x.state === "stale" ? " · застаріла" : ""}
                  </span>
                ))}
              </>
            )}
            {reconLoaded && reconUnmatched > 0 && <span style={{ color: C.warn, fontWeight: 600 }}>· {reconUnmatched} рядків годин не віднесено до жодного PM (немає в Allocate) — розберіть у «Переведення → Звірка PM»</span>}
          </div>
        )}
        <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", marginTop: 8, fontSize: 12.5 }}>
          <label style={{ color: C.muted }}>Порівняти з{" "}
            <select value={cmp} onChange={(e) => setCmp(e.target.value)} aria-label="Порівняння з попереднім періодом" style={{ width: "auto", padding: "4px 8px" }}>
              <option value="off">— не порівнювати</option>
              <option value="prev">попередньою відомістю</option>
              <option value="lastMonth">тією ж половиною минулого місяця</option>
            </select>
          </label>
          <button className="link" style={{ color: C.muted, textDecoration: "none" }} aria-expanded={showHist} onClick={() => setShowHist((v) => !v)}>
            Історія вивантажень{(pay.sends || []).length ? " · " + pay.sends.length : ""} {showHist ? "▴" : "▾"}
          </button>
        </div>
        {diff && (
          <div style={{ marginTop: 10, background: "#F8FAFC", border: "1px solid " + C.lineSoft, borderRadius: 8, padding: "10px 14px", fontSize: 13 }}>
            <div style={{ color: C.ink2, fontWeight: 600 }}>
              Проти «{prevLabel}»: нових {diff.added.length}, зникли {diff.gone.length}, змінились {diff.changed.length}
              {!diff.added.length && !diff.gone.length && !diff.changed.length && " — без змін"}
            </div>
            {[["Нові", diff.added.map((r) => r.name)], ["Зникли", diff.gone.map((r) => r.name)],
              ["Змінились", diff.changed.map(({ r, was }) => r.name + ": " + (was.tag || "—") + " → " + (r.tag || "—") + (was.legal !== r.legal ? " · юрособа " + (was.legal || "—") + " → " + (r.legal || "—") : "") + (was.type !== r.type ? " · " + (was.type || "—") + " → " + (r.type || "—") : ""))]]
              .filter(([, l]) => l.length).map(([t, l]) => (
                <details key={t} style={{ marginTop: 6 }}>
                  <summary style={{ cursor: "pointer", color: C.ink2 }}>{t}: {l.length}</summary>
                  <ul style={{ margin: "6px 0 0", paddingLeft: 18, color: C.muted, wordBreak: "break-word" }}>{l.map((x, i) => <li key={i}>{x}</li>)}</ul>
                </details>
              ))}
            <div style={{ ...small, marginTop: 6 }}>Парттайм у порівняння не потрапляє: він іде лише у відомості другої половини.</div>
          </div>
        )}
        {showHist && (
          <div style={{ marginTop: 10, fontSize: 13 }}>
            {(pay.sends || []).length === 0 ? <span style={{ color: C.muted }}>Ще нічого не вивантажували.</span> : (
              <table>
                <thead><tr><th>Коли</th><th>Хто</th><th>Період</th><th style={{ textAlign: "right" }}>Відомостей</th><th style={{ textAlign: "right" }}>Людей</th><th>Стан</th></tr></thead>
                <tbody>
                  {pay.sends.slice(0, 10).map((x, i) => (
                    <tr key={i}>
                      <td className="num">{fmtAt(x.at)}</td><td>{x.by}</td>
                      <td>{x.url ? <a href={x.url} target="_blank" rel="noreferrer" style={{ color: C.signal }}>{x.label}</a> : x.label}</td>
                      <td className="num" style={{ textAlign: "right" }}>{x.tabs}</td><td className="num" style={{ textAlign: "right" }}>{x.count}</td>
                      <td style={{ color: x.bad ? C.warn : x.approved ? "#15803D" : C.muted }}>{x.bad ? "з проблемами: " + x.bad : x.approved ? "затверджено" : "без затвердження"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </section>

      <section style={{ ...card, padding: "14px 20px" }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <button style={chip(view === "all")} onClick={() => setView("all")}>Усі · {rows.length}</button>
          {statements.map((s) => (
            <button key={s.key} style={chip(view === s.key)} onClick={() => setView(s.key)}>
              {s.key} · {s.rows.length}{s.bad ? <span style={{ color: view === s.key ? "#FFD9A8" : C.warn }}> · ⚠ {s.bad}</span> : null}
            </button>
          ))}
          <button style={chip(view === "bad")} onClick={() => setView("bad")}>З проблемами · {badCount}</button>
          {included.some((r) => r.ot > 0) && <button style={{ ...chip(view === "ot"), ...(view === "ot" ? {} : { background: "#FEF3C7", borderColor: "#F59E0B" }) }} onClick={() => setView("ot")}>Овертайм · {included.filter((r) => r.ot > 0).length}</button>}
          <button style={chip(view === "fpv")} onClick={() => setView("fpv")}>FPV · {rows.filter((r) => r.kind === "fpv").length}</button>
          <button style={chip(view === "off")} onClick={() => setView("off")}>Виключені · {rows.filter((r) => r.off).length}</button>
          <button className="link" style={{ marginLeft: "auto", fontSize: 12.5 }} aria-pressed={showAdv} onClick={() => setShowAdv((v) => !v)}>
            {showAdv ? "Сховати «Фікс. розподіл» і «Тег як у»" : "Показати «Фікс. розподіл» і «Тег як у»"}
          </button>
          <input type="text" value={query} onChange={(e) => { setQuery(e.target.value); setShown(80); }} placeholder="Пошук: ім'я або код" aria-label="Пошук у відомостях" style={{ width: 220 }} />
        </div>
      </section>

      {canEdit && selRows.length > 0 && (
        <section style={{ ...card, padding: "10px 16px", background: C.signalSoft, borderColor: "#BFDBFE", position: "sticky", top: 8, zIndex: 5 }}>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <b>Вибрано {selRows.length}</b>
            <select value="" aria-label="Масово: тип" style={{ width: "auto" }} onChange={(e) => { if (e.target.value) bulk((r) => (r.kind === "fpv" ? { type: e.target.value } : { payType: e.target.value })); }}>
              <option value="">Тип…</option><option value="Штат">Штат</option><option value="Гіг">Гіг</option>
            </select>
            <select value="" aria-label="Масово: юрособа" style={{ width: "auto", maxWidth: 220 }} onChange={(e) => { if (e.target.value) bulk((r) => (r.kind === "fpv" ? { legal: e.target.value } : { payLegal: e.target.value })); }}>
              <option value="">Юрособа…</option>{legalNames.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <button className="ghost" onClick={() => bulk((r) => (r.kind === "fpv" ? {} : { payOff: !r.off }))}>Виключити / повернути</button>
            <button className="link" style={{ marginLeft: "auto" }} onClick={() => setSel({})}>зняти вибір</button>
          </div>
        </section>
      )}

      <section style={{ ...card, overflow: "hidden" }}>
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                {canEdit && <th style={{ width: 34 }}>
                  <input type="checkbox" aria-label="Вибрати всі видимі" style={{ width: "auto" }}
                    checked={visible.length > 0 && visible.slice(0, shown).every((r) => sel[r.id])}
                    onChange={(e) => setSel(e.target.checked ? Object.fromEntries(visible.slice(0, shown).map((r) => [r.id, true])) : {})} />
                </th>}
                <th style={{ minWidth: 230, position: "sticky", left: 0, background: C.surface }}>ПІБ</th>
                <th style={{ minWidth: 110 }}>Тип</th>
                <th style={{ minWidth: 170 }}>Юрособа</th>
                <th style={{ minWidth: 80 }}>ІПН</th>
                <th style={{ minWidth: 220 }}>Тег</th>
                {included.some((r) => r.ot > 0) && <th style={{ minWidth: 90, textAlign: "center", background: "#FEF3C7" }} title="Овертайм із Табелю за період відомості">Овертайм, год</th>}
                {showAdv && <th style={{ minWidth: 200 }}>Фікс. розподіл</th>}
                {showAdv && <th style={{ minWidth: 170 }}>Тег як у</th>}
                <th style={{ minWidth: 70, textAlign: "center" }}>У відомість</th>
              </tr>
            </thead>
            <tbody>
              {visible.slice(0, shown).map((r) => (
                <tr key={r.id} style={r.off ? { opacity: 0.55 } : undefined}>
                  {canEdit && <td><input type="checkbox" aria-label={"Вибрати " + r.name} style={{ width: "auto" }} checked={!!sel[r.id]} onChange={(e) => setSel((m) => ({ ...m, [r.id]: e.target.checked }))} /></td>}
                  <td style={{ position: "sticky", left: 0, background: C.surface }}>
                    {r.kind === "emp" && openCard
                      ? <button className="link" style={{ color: C.ink, textDecoration: "none", fontWeight: 600, textAlign: "left" }} onClick={() => openCard(r.id)}>{r.name}</button>
                      : <span style={{ fontWeight: 600 }}>{r.name}</span>}
                    <div style={small}>
                      {r.kind === "fpv" ? "FPV" : r.source}{r.notes && r.notes.length ? " · " + r.notes.join("; ") : ""}
                      {canEdit && <> · <button className="link" style={{ fontSize: 11.5 }} onClick={() => askFio(r)}>ПІБ</button></>}
                    </div>
                    {!r.off && r.problems.length > 0 && <div style={{ fontSize: 11.5, color: C.warn }}>{r.problems.join(" · ")}</div>}
                  </td>
                  <td style={{ padding: 4 }}>
                    <select value={r.kind === "fpv" ? r.type : (employees.find((e) => e.id === r.id) || {}).payType || ""} aria-label={"Тип, " + r.name}
                      onChange={(e) => edit(r, r.kind === "fpv" ? { type: e.target.value } : { payType: e.target.value })} style={{ padding: "6px 8px" }}>
                      {r.kind !== "fpv" && <option value="">{r.typeAuto ? "з файлу: " + r.typeAuto : "—"}</option>}
                      <option value="Штат">Штат</option><option value="Гіг">Гіг</option>
                    </select>
                  </td>
                  <td style={{ padding: 4 }}>
                    {(() => {
                      const cur = r.kind === "fpv" ? r.legal : (employees.find((e) => e.id === r.id) || {}).payLegal || "";
                      const extra = cur && !legalNames.includes(cur) ? [cur] : [];
                      return (
                        <select value={cur} aria-label={"Юрособа, " + r.name} style={{ padding: "6px 8px", maxWidth: 220 }}
                          onChange={(e) => edit(r, r.kind === "fpv" ? { legal: e.target.value } : { payLegal: e.target.value })}>
                          <option value="">—</option>
                          {legalNames.map((n) => <option key={n} value={n}>{n}</option>)}
                          {extra.map((n) => <option key={"x" + n} value={n}>{n} (немає в довіднику)</option>)}
                        </select>
                      );
                    })()}
                  </td>
                  <td>
                    <button className="link num" style={{ fontSize: 12, color: inn[r.id] ? C.ink2 : C.stop }} onClick={() => askInn(r)}
                      title={inn[r.id] ? "Змінити ІПН" : "Ввести ІПН"}>
                      {inn[r.id] ? (shownInn[r.id] || inn[r.id].m) : "ввести"}
                    </button>
                    {inn[r.id] && <div><button className="link" style={{ fontSize: 11 }} onClick={() => revealInn(r)}>{shownInn[r.id] ? "сховати" : "показати"}</button></div>}
                  </td>
                  <td className="num" style={{ fontSize: 12, wordBreak: "break-all", color: r.tag ? C.ink : C.muted, fontWeight: 600 }}>{r.tag || "—"}</td>
                  {included.some((x) => x.ot > 0) && <td className="num" style={{ textAlign: "center", fontWeight: 700, background: r.ot > 0 ? "#FEF3C7" : undefined, color: r.ot > 0 ? "#B45309" : C.muted }}>{r.ot > 0 ? r.ot : "—"}{r.ot > 0 && (r.otBy || []).map((x) => <div key={x.project} style={{ fontWeight: 400, fontSize: 11, color: C.ink2 }}>{x.project} {x.hours}</div>)}</td>}
                  {showAdv && (<>
                  <td style={{ padding: 4 }}>
                    <input type="text" defaultValue={r.fixed} key={r.id + "|" + r.fixed} placeholder={r.fileFixed ? "з файлу: " + r.fileFixed : "напр. cbx-80,cbx_pos-20"}
                      aria-label={"Фіксований розподіл, " + r.name} className="num" style={{ fontSize: 12 }} disabled={!canEdit}
                      onBlur={(e) => {
                        const v = e.target.value.trim();
                        if (v && parseFixed(v).bad.length) return setToast("Не розібрав: " + parseFixed(v).bad.join(", ") + ". Формат: cbx-80,cbx_pos-20");
                        edit(r, r.kind === "fpv" ? { fixed: v || "fpv-100" } : { payFixed: v });
                      }} />
                  </td>
                  <td style={{ padding: 4 }}>
                    {r.kind === "emp" ? (
                      <input type="text" list="pay-people" key={r.id + "|" + r.like} defaultValue={r.like ? ((rows.find((x) => x.id === r.like) || {}).name || "") : ""}
                        placeholder="—" aria-label={"Тег як у, " + r.name} disabled={!canEdit}
                        onBlur={(e) => { const id = likeId(e.target.value); if (id === null) return setToast("Не знайшов «" + e.target.value + "» — оберіть зі списку."); setEmp(r.id, { payLike: id }); }} />
                    ) : <span style={small}>—</span>}
                  </td>
                  </>)}
                  <td style={{ textAlign: "center" }}>
                    {r.kind === "emp"
                      ? <input type="checkbox" checked={!r.off} disabled={!canEdit} aria-label={"У відомість, " + r.name} style={{ width: "auto" }} onChange={(e) => setEmp(r.id, { payOff: !e.target.checked })} />
                      : <input type="checkbox" checked disabled={!canEdit} aria-label={"У відомість, " + r.name} style={{ width: "auto" }} onChange={() => setF(r.id, { active: false })} title="Зняти — прибрати з активних FPV" />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={{ padding: "12px 20px", borderTop: "1px solid " + C.lineSoft, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span className="num" style={{ color: C.muted, fontSize: 12.5 }}>
            показано {Math.min(shown, visible.length)} з {visible.length} · у відомостях {included.length} · відомостей {statements.length}
          </span>
          {visible.length > shown && <button className="link" onClick={() => setShown((n) => n + 200)}>показати ще</button>}
        </div>
      </section>

      </>)}
      {mode === "legal" && (
      <section style={{ ...card, padding: "16px 20px" }}>
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <h3 style={{ margin: 0, fontFamily: SERIF, fontSize: 16, fontWeight: 600 }}>Довідник юросіб</h3>
          <span style={{ color: C.muted, fontSize: 12.5 }}>з цього списку обирається юрособа людини; кожна юрособа — окремі відомості Штат і Гіг</span>
        </div>
        {legalBook.length === 0 ? (
          <p style={{ margin: "12px 0 0", color: C.muted, fontSize: 12.5 }}>Довідник порожній. Додайте юрособи нижче.</p>
        ) : (
          <table style={{ marginTop: 12 }}>
            <thead><tr>
              <th style={{ minWidth: 260 }}>Назва (як у відомостях)</th>
              <th style={{ width: 90, textAlign: "center" }}>Людей</th>
              <th style={{ width: 44 }} />
            </tr></thead>
            <tbody>
              {legalBook.map((x, i) => {
                const used = included.filter((r) => r.legal === x.name).length;
                return (
                  <tr key={x.name + i}>
                    <td style={{ padding: 4 }}>
                      <input type="text" defaultValue={x.name} key={"n" + x.name} disabled={!canEdit} aria-label="Назва юрособи"
                        onBlur={(e) => {
                          const v = e.target.value.trim();
                          if (!v || v === x.name) { e.target.value = x.name; return; }
                          if (legalNames.includes(v)) { setToast("«" + v + "» уже є в довіднику."); e.target.value = x.name; return; }
                          setLegalBook(legalBook.map((y, j) => (j === i ? { ...y, name: v } : y)));
                          // Перейменування переносимо в картки людей і FPV, де юрособу поставили вручну.
                          setEmployees((p) => p.map((e2) => (e2.payLegal === x.name ? { ...e2, payLegal: v, updatedAt: stamp() } : e2)));
                          setFpv((p) => (p || []).map((f) => (f.legal === x.name ? { ...f, legal: v, updatedAt: stamp() } : f)));
                        }} />
                    </td>
                    <td className="num" style={{ textAlign: "center" }}>{used || "—"}</td>
                    <td style={{ textAlign: "center" }}>
                      {canEdit && (
                        <button className="link" aria-label={"Прибрати " + x.name} style={{ color: C.stop }}
                          onClick={() => {
                            if (!window.confirm("Прибрати «" + x.name + "» з довідника?" + (used ? "\n\nЇї зараз мають " + used + " " + plural(used, "людина", "людини", "людей") + " — у них з'явиться позначка «немає в довіднику»." : ""))) return;
                            setLegalBook(legalBook.filter((y, j) => j !== i));
                          }}>×</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {canEdit && (
          <form style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}
            onSubmit={(e) => {
              e.preventDefault();
              const v = e.target.elements.newLegal.value.trim();
              if (!v) return;
              if (legalNames.some((n) => low(n) === low(v))) return setToast("«" + v + "» уже є в довіднику.");
              setLegalBook([...legalBook, { name: v }]);
              e.target.reset();
            }}>
            <input name="newLegal" type="text" placeholder="ТОВ «…» або ФОП …" aria-label="Нова юрособа" style={{ width: 320 }} />
            <button type="submit" style={btn(true)}>Додати</button>
          </form>
        )}
      </section>

      )}
      {mode === "fpv" && (
      <section style={{ ...card, padding: "16px 20px" }}>
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <h3 style={{ margin: 0, fontFamily: SERIF, fontSize: 16, fontWeight: 600 }}>Довідник FPV</h3>
          <span style={{ color: C.muted, fontSize: 12.5 }}>окремі люди поза PeopleForce; у відомості йдуть разом з усіма, розподіл за замовчуванням fpv-100</span>
          {canEdit && <button onClick={() => fileRef.current && fileRef.current.click()} style={{ ...btn(true), marginLeft: "auto" }}>Імпорт з таблиці «Теги ЗП»</button>}
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: "none" }} aria-label="Файл з аркушем «Співробітники»"
            onChange={(e) => { const f = e.target.files && e.target.files[0]; if (f) readFile(f); e.target.value = ""; }} />
        </div>
        {imp && (
          <div style={{ marginTop: 14, background: "#F8FAFC", border: "1px solid " + C.lineSoft, borderRadius: 8, padding: "14px 16px", fontSize: 13 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>«{imp.file}», аркуш «{imp.sheet}»</p>
            <p style={{ margin: "6px 0 0" }}>FPV (розподіл лише fpv): <b>{imp.fp.length}</b> — нових {imp.fp.filter((x) => !x.old).length}, оновиться {imp.fp.filter((x) => x.old).length}. ІПН зберігаються окремо — бачать лише адміністратор і бухгалтер.</p>
            <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8 }}>
              <input type="checkbox" checked={imp.withEmp} style={{ width: "auto" }} onChange={(e) => setImp((x) => ({ ...x, withEmp: e.target.checked }))} />
              Співробітникам, яких знайдено в довіднику ({imp.emp.length}), записати ПІБ повністю, фіксований розподіл (якщо немає табеля) і Штат/Гіг з файлу
            </label>
            <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6 }}>
              <input type="checkbox" checked={imp.withInn} style={{ width: "auto" }} onChange={(e) => setImp((x) => ({ ...x, withInn: e.target.checked }))} />
              і їхні ІПН з файлу
            </label>
            {imp.lost.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary style={{ cursor: "pointer", color: C.warn }}>Не знайдено в довіднику: {imp.lost.length} — їх пропустимо</summary>
                <p style={{ margin: "6px 0 0", color: C.muted }}>{imp.lost.map((x) => x.name).join(", ")}</p>
              </details>
            )}
            <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
              <button className="ghost" onClick={applyImport} style={{ ...btn(true), background: C.signalSoft, color: C.signal }}>Імпортувати</button>
              <button className="ghost" onClick={() => setImp(null)}>Скасувати</button>
            </div>
          </div>
        )}
        {canEdit && <div style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap" }}>
          <input type="text" value={newFpv} onChange={(e) => setNewFpv(e.target.value)} placeholder="Прізвище Ім'я По батькові" aria-label="Нова людина FPV"
            onKeyDown={(e) => { if (e.key === "Enter") addFpv(); }} style={{ width: 320 }} />
          <button onClick={addFpv} style={btn(true)}>Додати</button>
        </div>}
        {(() => {
          const list = rows.filter((r) => r.kind === "fpv");
          if (!list.length) return <p style={{ margin: "14px 0 0", color: C.muted, fontSize: 12.5 }}>Активних FPV немає. Додайте людей вище або імпортуйте з таблиці «Теги ЗП».</p>;
          return (
            <div style={{ overflowX: "auto", marginTop: 14 }}>
              <table>
                <thead><tr>
                  <th style={{ minWidth: 260 }}>ПІБ</th><th style={{ minWidth: 110 }}>Тип</th><th style={{ minWidth: 200 }}>Юрособа</th>
                  <th style={{ minWidth: 90 }}>ІПН</th><th style={{ minWidth: 180 }}>Розподіл</th><th style={{ width: 90, textAlign: "center" }}>Активний</th>
                </tr></thead>
                <tbody>
                  {list.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <span style={{ fontWeight: 600 }}>{r.name}</span>
                        {canEdit && <> · <button className="link" style={{ fontSize: 12 }} onClick={() => askFio(r)}>змінити</button></>}
                        {r.problems.length > 0 && <div style={{ fontSize: 11.5, color: C.warn }}>{r.problems.join(" · ")}</div>}
                      </td>
                      <td style={{ padding: 4 }}>
                        <select value={r.type} disabled={!canEdit} aria-label={"Тип, " + r.name} onChange={(e) => setF(r.id, { type: e.target.value })} style={{ padding: "6px 8px" }}>
                          <option value="Штат">Штат</option><option value="Гіг">Гіг</option>
                        </select>
                      </td>
                      <td style={{ padding: 4 }}>
                        <select value={r.legal} disabled={!canEdit} aria-label={"Юрособа, " + r.name} onChange={(e) => setF(r.id, { legal: e.target.value })} style={{ padding: "6px 8px" }}>
                          <option value="">—</option>
                          {legalNames.map((n) => <option key={n} value={n}>{n}</option>)}
                          {r.legal && !legalNames.includes(r.legal) && <option value={r.legal}>{r.legal} (немає в довіднику)</option>}
                        </select>
                      </td>
                      <td>
                        <button className="link num" style={{ fontSize: 12, color: inn[r.id] ? C.ink2 : C.stop }} onClick={() => askInn(r)}>{inn[r.id] ? (shownInn[r.id] || inn[r.id].m) : "ввести"}</button>
                        {inn[r.id] && <div><button className="link" style={{ fontSize: 11 }} onClick={() => revealInn(r)}>{shownInn[r.id] ? "сховати" : "показати"}</button></div>}
                      </td>
                      <td style={{ padding: 4 }}>
                        <input type="text" className="num" defaultValue={r.fixed} key={r.id + "|" + r.fixed} disabled={!canEdit} aria-label={"Розподіл, " + r.name} style={{ fontSize: 12 }}
                          onBlur={(e) => {
                            const v = e.target.value.trim();
                            if (v && parseFixed(v).bad.length) return setToast("Не розібрав: " + parseFixed(v).bad.join(", ") + ". Формат: fpv-100");
                            setF(r.id, { fixed: v || "fpv-100" });
                          }} />
                      </td>
                      <td style={{ textAlign: "center" }}>
                        <input type="checkbox" checked disabled={!canEdit} style={{ width: "auto" }} aria-label={"Активний, " + r.name}
                          onChange={() => setF(r.id, { active: false })} title="Зняти — прибрати з активних (у відомості не потраплятиме)" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })()}
        {(fpv || []).filter((f) => f.active === false).length > 0 && (
          <details style={{ marginTop: 10, fontSize: 12.5 }}>
            <summary style={{ cursor: "pointer", color: C.muted }}>Неактивні FPV: {(fpv || []).filter((f) => f.active === false).length}</summary>
            <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
              {(fpv || []).filter((f) => f.active === false).map((f) => (
                <li key={f.id}>{f.name}{canEdit && <> · <button className="link" onClick={() => setF(f.id, { active: true })}>повернути</button></>}</li>
              ))}
            </ul>
          </details>
        )}
      </section>
      )}
    </div>
  );
}
