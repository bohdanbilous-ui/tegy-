"use client";
import React from "react";
import { MAX_OVERTIME, otTotal } from "../lib/overtime";

/* Овертайм людини за період: рядки «проєкт + години». Усе, що понад норму, можна віднести на інші юніти. */
export default function OvertimeCell({ list, projects, disabled, name, onChange }) {
  const rows = list || [];
  const used = new Set(rows.map((x) => x.project));
  const free = (projects || []).filter((p) => !used.has(p));
  const set = (i, patch) => onChange(rows.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const del = (i) => onChange(rows.filter((_, j) => j !== i));
  const box = { padding: "5px 4px", fontSize: 12.5 };
  return (
    <div style={{ display: "grid", gap: 4, minWidth: 190 }}>
      {rows.map((x, i) => (
        <div key={x.project} style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <select value={x.project} disabled={disabled} aria-label={name + ", проєкт овертайму"} style={{ ...box, flex: 1, minWidth: 0 }}
            onChange={(ev) => set(i, { project: ev.target.value })}>
            {[x.project, ...free].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <input type="number" className="num" min="0" max={MAX_OVERTIME} step="0.5" value={x.hours} disabled={disabled}
            aria-label={name + ", овертайм, годин, " + x.project} style={{ ...box, width: 58, textAlign: "center" }}
            onChange={(ev) => set(i, { hours: ev.target.value === "" ? 0 : Math.max(0, Math.min(MAX_OVERTIME, Number(ev.target.value) || 0)) })} />
          {!disabled && <button className="del" onClick={() => del(i)} aria-label={"Прибрати овертайм на " + x.project} title="Прибрати">✕</button>}
        </div>
      ))}
      {!disabled && free.length > 0 && (
        <select value="" aria-label={name + ", додати проєкт для овертайму"} style={{ ...box, color: "#64748B" }}
          onChange={(ev) => { if (ev.target.value) onChange([...rows, { project: ev.target.value, hours: 1 }]); }}>
          <option value="">+ овертайм на проєкт…</option>
          {free.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      )}
      {rows.length > 1 && <div className="num" style={{ fontSize: 11.5, color: "#64748B", textAlign: "right" }}>разом {otTotal(rows)} год</div>}
    </div>
  );
}
