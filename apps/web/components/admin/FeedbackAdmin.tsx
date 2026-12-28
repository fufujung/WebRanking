"use client";

import { useMemo, useState, useTransition } from "react";
import { deleteFeedback, setFeedbackClosed, type FormState } from "@/app/admin/actions";
import { channelLabel, channelOptions, nextSeasonLabel, playerQuestions, ratingLabel, roleLabel, viewerQuestions, type FeedbackReport, type FeedbackRole } from "@/lib/feedback";
import { fmtDateTime } from "@/lib/format";

const stars = (n: number) => "★".repeat(n) + "☆".repeat(5 - n);
const num = (n: number | null) => (n === null ? "–" : n.toFixed(2));

function Bars({ rows }: { rows: { label: string; average: number | null; count: number }[] }) {
  return (
    <div className="fb-bars">
      {rows.map((r) => (
        <div key={r.label} className="fb-bar">
          <span>{r.label}</span>
          <div className="fb-bar-track" aria-hidden><div className="fb-bar-fill" style={{ width: `${((r.average ?? 0) / 5) * 100}%` }} /></div>
          <span className="small"><strong>{num(r.average)}</strong> <span className="muted">({r.count})</span></span>
        </div>
      ))}
    </div>
  );
}

/** CSV with a BOM so Excel opens Thai text correctly. */
function toCsv(report: FeedbackReport) {
  const keys = [...new Set([...playerQuestions, ...viewerQuestions].map((q) => q.key))];
  const head = ["เวลา", "เป็น", "ภาพรวม", ...keys.map((k) => ratingLabel[k]), "ซีซั่นหน้า", "ช่องทาง", "ชอบ", "ควรปรับ", "ไอเดีย", "ชื่อ", "Discord", "ส่งจาก"];
  const cell = (v: unknown) => `"${String(v ?? "").replaceAll('"', '""')}"`;
  const lines = report.data.map((r) => [
    new Date(r.createdAt).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" }),
    roleLabel[r.role],
    r.overall,
    ...keys.map((k) => r.ratings[k] ?? ""),
    r.nextSeason ? nextSeasonLabel[r.nextSeason] : "",
    r.channels.map((c) => channelLabel[c] ?? c).join(", "),
    r.liked, r.improve, r.idea, r.name, r.discordName, r.source === "DISCORD" ? "Discord" : "เว็บ",
  ].map(cell).join(","));
  return "\uFEFF" + [head.map(cell).join(","), ...lines].join("\r\n");
}

export function FeedbackAdmin({ tournamentId, report, publicUrl }: { tournamentId: string; report: FeedbackReport; publicUrl: string }) {
  const [state, setState] = useState<FormState>();
  const [pending, start] = useTransition();
  const [filter, setFilter] = useState<FeedbackRole | "ALL">("ALL");
  const [copied, setCopied] = useState(false);
  const s = report.summary;
  const shown = useMemo(() => report.data.filter((r) => filter === "ALL" || r.role === filter), [report.data, filter]);

  const download = () => {
    const url = URL.createObjectURL(new Blob([toCsv(report)], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `feedback-${report.tournament.name.replace(/[^\p{L}\p{N}]+/gu, "-")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="stack">
      <div className="card stack">
        <div className="row between">
          <div>
            <strong>{report.open ? "🟢 เปิดรับฟีดแบ็กอยู่" : report.over ? "🔴 ปิดรับฟีดแบ็กแล้ว" : "⏳ จะเปิดเองเมื่อจบการแข่งขัน"}</strong>
            <p className="muted small" style={{ margin: "4px 0 0" }}>ส่งลิงก์นี้ให้นักกีฬาและคนดู ไม่ต้องล็อกอินก็ตอบได้ ใน Discord ใช้ <code>/tour feedback</code> โพสต์ปุ่มให้ฟีดแบ็ก</p>
          </div>
          {report.over && (
            <button className="btn btn-sm" disabled={pending} onClick={() => start(async () => setState(await setFeedbackClosed(tournamentId, report.open)))}>
              {report.open ? "ปิดรับฟีดแบ็ก" : "เปิดรับอีกครั้ง"}
            </button>
          )}
        </div>
        <div className="row">
          <input readOnly value={publicUrl} aria-label="ลิงก์แบบฟอร์ม" style={{ flex: 1, minWidth: 0 }} onFocus={(e) => e.currentTarget.select()} />
          <button className="btn btn-sm" type="button" onClick={() => navigator.clipboard?.writeText(publicUrl).then(() => setCopied(true))}>{copied ? "คัดลอกแล้ว" : "คัดลอกลิงก์"}</button>
          <a className="btn btn-sm" href={publicUrl} target="_blank" rel="noreferrer">เปิดแบบฟอร์ม</a>
        </div>
        {state?.error && <div className="error">{state.error}</div>}
        {state?.ok && <div className="success">{state.ok}</div>}
      </div>

      <div className="grid-stats" style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))" }}>
        <div className="card stat"><span className="stat-value">{s.total}</span><span className="stat-label">คำตอบทั้งหมด</span></div>
        <div className="card stat"><span className="stat-value">{num(s.overall)}</span><span className="stat-label">คะแนนภาพรวม (เต็ม 5)</span></div>
        <div className="card stat"><span className="stat-value">{s.player.count}</span><span className="stat-label">นักกีฬา · เฉลี่ย {num(s.player.overall)}</span></div>
        <div className="card stat"><span className="stat-value">{s.viewer.count}</span><span className="stat-label">คนดู · เฉลี่ย {num(s.viewer.overall)}</span></div>
      </div>

      {s.total > 0 && (
        <>
          <div className="card stack">
            <h3 style={{ margin: 0 }}>ภาพรวม (จำนวนคนต่อดาว)</h3>
            <div className="fb-bars">
              {[5, 4, 3, 2, 1].map((n) => (
                <div key={n} className="fb-bar">
                  <span>{stars(n)}</span>
                  <div className="fb-bar-track" aria-hidden><div className="fb-bar-fill" style={{ width: `${(s.stars[n] / s.total) * 100}%` }} /></div>
                  <span className="small">{s.stars[n]} คน</span>
                </div>
              ))}
            </div>
            <p className="small" style={{ margin: 0 }}>
              ซีซั่นหน้า: มา/ดูแน่นอน <strong>{s.nextSeason.YES}</strong> · อาจจะ <strong>{s.nextSeason.MAYBE}</strong> · ไม่ <strong>{s.nextSeason.NO}</strong>
            </p>
          </div>
          {s.player.count > 0 && (
            <div className="card stack">
              <h3 style={{ margin: 0 }}>🏀 นักกีฬา ({s.player.count})</h3>
              <Bars rows={playerQuestions.map((q) => ({ label: q.label, ...s.player.ratings[q.key] }))} />
            </div>
          )}
          {s.viewer.count > 0 && (
            <div className="card stack">
              <h3 style={{ margin: 0 }}>📺 คนดู ({s.viewer.count})</h3>
              <Bars rows={viewerQuestions.map((q) => ({ label: q.label, ...s.viewer.ratings[q.key] }))} />
              <p className="small" style={{ margin: 0 }}>ดูจาก: {channelOptions.map((c) => `${c.label} ${s.channels[c.key] ?? 0}`).join(" · ")}</p>
            </div>
          )}

          <div className="card">
            <div className="row between">
              <h3 style={{ margin: 0 }}>คำตอบทั้งหมด</h3>
              <div className="row">
                <select value={filter} onChange={(e) => setFilter(e.target.value as FeedbackRole | "ALL")} aria-label="กรอง">
                  <option value="ALL">ทุกคน ({s.total})</option>
                  <option value="PLAYER">นักกีฬา ({s.player.count})</option>
                  <option value="VIEWER">คนดู ({s.viewer.count})</option>
                </select>
                <button className="btn btn-sm" type="button" onClick={download}>ดาวน์โหลด CSV (Excel)</button>
              </div>
            </div>
            {shown.map((r) => (
              <div key={r.id} className="fb-answer">
                <div className="row between small">
                  <span>
                    <span className="badge">{r.role === "PLAYER" ? "🏀 นักกีฬา" : "📺 คนดู"}</span>{" "}
                    <span style={{ color: "var(--accent)" }}>{stars(r.overall)}</span>{" "}
                    <strong>{r.name || r.discordName || "ไม่ระบุชื่อ"}</strong>
                    {r.name && r.discordName && <span className="muted"> · Discord {r.discordName}</span>}
                  </span>
                  <span className="muted">
                    {fmtDateTime(r.createdAt)} · {r.source === "DISCORD" ? "Discord" : "เว็บ"}
                    <button
                      className="btn btn-sm btn-danger"
                      style={{ marginLeft: 8 }}
                      disabled={pending}
                      onClick={() => { if (confirm("ลบคำตอบนี้?")) start(async () => setState(await deleteFeedback(tournamentId, r.id))); }}
                    >ลบ</button>
                  </span>
                </div>
                {Object.keys(r.ratings).length > 0 && (
                  <span className="muted small">{Object.entries(r.ratings).map(([k, v]) => `${ratingLabel[k] ?? k} ${v}`).join(" · ")}</span>
                )}
                {(r.nextSeason || r.channels.length > 0) && (
                  <span className="muted small">
                    {r.nextSeason && `ซีซั่นหน้า: ${nextSeasonLabel[r.nextSeason]}`}
                    {r.nextSeason && r.channels.length > 0 && " · "}
                    {r.channels.length > 0 && `ดูจาก ${r.channels.map((c) => channelLabel[c] ?? c).join(", ")}`}
                  </span>
                )}
                {r.liked && <p><strong>ชอบ:</strong> {r.liked}</p>}
                {r.improve && <p><strong>ควรปรับ:</strong> {r.improve}</p>}
                {r.idea && <p><strong>ไอเดีย:</strong> {r.idea}</p>}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
