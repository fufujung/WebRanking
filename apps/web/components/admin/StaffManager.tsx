"use client";

import { useActionState, useState, useTransition } from "react";
import { createStaff, deleteStaff, resetStaffPassword, updateStaff } from "@/app/admin/actions";
import type { StaffAccountInfo, StaffLogEntry } from "@/lib/types";
import { fmtDateTime } from "@/lib/format";
import { describeStaffAction } from "@/lib/staffLog";

/** What Bank copies and sends to the helper: the login address part is his to add. */
function LoginSlip({ title, username, password }: { title: string; username: string; password: string }) {
  const slip = `ไอดี: ${username}\nรหัสผ่าน: ${password}`;
  const [copied, setCopied] = useState(false);
  return (
    <div className="success staff-slip" role="status">
      <strong>{title}</strong>
      <span className="small">คัดลอกส่งให้ผู้ช่วย ระบบแสดงรหัสนี้ครั้งเดียว</span>
      <textarea readOnly rows={2} value={slip} onFocus={(e) => e.target.select()} data-testid="staff-slip" />
      <button
        type="button"
        className="btn btn-sm"
        onClick={async () => {
          await navigator.clipboard?.writeText(slip).catch(() => {});
          setCopied(true);
        }}
      >
        {copied ? "คัดลอกแล้ว ✓" : "คัดลอก"}
      </button>
    </div>
  );
}

function StaffRow({ a, onPassword }: { a: StaffAccountInfo; onPassword: (p: { name: string; username: string; password: string }) => void }) {
  const [busy, start] = useTransition();
  const [discord, setDiscord] = useState(a.discordId ?? "");
  const [error, setError] = useState<string | null>(null);
  const act = (fn: () => Promise<{ error?: string }>) =>
    start(async () => {
      const res = await fn();
      setError(res.error ?? null);
    });
  return (
    <div className={`card staff-card ${a.active ? "" : "staff-off"}`} data-testid="staff-row">
      <div className="staff-head">
        <div>
          <strong>{a.name}</strong>
          <div className="muted small" style={{ fontFamily: "monospace" }}>{a.username}</div>
        </div>
        {a.active ? <span className="badge badge-ONGOING">เปิดใช้</span> : <span className="badge">ปิดอยู่</span>}
      </div>
      <div className="muted small">เข้าล่าสุด {fmtDateTime(a.lastLoginAt)} · ทำไปแล้ว {a.actions} ครั้ง</div>
      <form
        className="staff-discord"
        onSubmit={(e) => {
          e.preventDefault();
          act(() => updateStaff(a.id, { discordId: discord.trim() }));
        }}
      >
        <label className="grow">
          Discord ID (ใช้ปุ่มผู้จัดในบอทได้)
          <input value={discord} onChange={(e) => setDiscord(e.target.value)} inputMode="numeric" placeholder="เช่น 123456789012345678" maxLength={22} />
        </label>
        <button className="btn btn-sm" disabled={busy || discord.trim() === (a.discordId ?? "")}>บันทึก</button>
      </form>
      <div className="staff-actions">
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          onClick={() => act(() => updateStaff(a.id, { active: !a.active }))}
        >
          {a.active ? "ปิดไอดี" : "เปิดไอดี"}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          onClick={() => {
            if (!confirm(`สุ่มรหัสผ่านใหม่ให้ ${a.name}? รหัสเดิมใช้ไม่ได้ทันที`)) return;
            start(async () => {
              const res = await resetStaffPassword(a.id);
              setError(res.error ?? null);
              if (res.password) onPassword({ name: a.name, username: a.username, password: res.password });
            });
          }}
        >
          สุ่มรหัสใหม่
        </button>
        <button
          type="button"
          className="btn btn-sm btn-danger"
          disabled={busy}
          onClick={() => {
            if (confirm(`ลบไอดี ${a.name} (${a.username}) และบันทึกของเขาทิ้ง? ถ้าแค่พักไว้ กด "ปิดไอดี" แทน`)) act(() => deleteStaff(a.id));
          }}
        >
          ลบ
        </button>
      </div>
      {error && <div className="error">{error}</div>}
    </div>
  );
}

export function StaffManager({ accounts, log }: { accounts: StaffAccountInfo[]; log: StaffLogEntry[] }) {
  const [state, action, pending] = useActionState(createStaff, undefined);
  const [reset, setReset] = useState<{ name: string; username: string; password: string } | null>(null);
  const [who, setWho] = useState("");
  const shown = who ? log.filter((r) => r.staffId === who) : log;
  return (
    <div className="stack">
      <form action={action} className="card form">
        <h2 style={{ margin: 0 }}>สร้างไอดีผู้ช่วย</h2>
        <div className="form-row" style={{ alignItems: "end" }}>
          <label>ชื่อเรียก<input name="name" required maxLength={60} placeholder="เช่น น้องเอ" /></label>
          <label>
            ไอดี (เว้นว่าง = สุ่มให้)
            <input name="username" maxLength={32} autoCapitalize="none" spellCheck={false} placeholder="เช่น ot-k7m2qd" />
          </label>
          <label>Discord ID (ไม่ใส่ก็ได้)<input name="discordId" inputMode="numeric" maxLength={22} /></label>
          <button className="btn btn-primary" disabled={pending}>{pending ? "กำลังสร้าง…" : "สร้างไอดี"}</button>
        </div>
        {state?.error && <div className="error">{state.error}</div>}
        {state?.created && <LoginSlip title={`สร้างไอดีให้ ${state.created.name} แล้ว`} username={state.created.username} password={state.created.password} />}
      </form>
      {reset && <LoginSlip title={`รหัสใหม่ของ ${reset.name}`} username={reset.username} password={reset.password} />}

      {accounts.length ? (
        <div className="staff-grid">
          {accounts.map((a) => <StaffRow key={a.id} a={a} onPassword={setReset} />)}
        </div>
      ) : (
        <p className="muted">ยังไม่มีผู้ช่วย</p>
      )}

      <div className="card">
        <div className="staff-head">
          <h2 style={{ margin: 0 }}>ใครทำอะไร</h2>
          <select value={who} onChange={(e) => setWho(e.target.value)} aria-label="เลือกผู้ช่วย">
            <option value="">ทุกคน</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
        {shown.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>เวลา</th><th>ใคร</th><th>ทำอะไร</th><th>ที่</th></tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id}>
                    <td className="muted">{fmtDateTime(r.createdAt)}</td>
                    <td>{r.staffName}</td>
                    <td>{describeStaffAction(r.method, r.path)}</td>
                    <td className="muted small" style={{ fontFamily: "monospace", wordBreak: "break-all" }}>{r.method === "LOGIN" ? "" : r.path}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">ยังไม่มีบันทึก</p>
        )}
      </div>
    </div>
  );
}
