"use client";

import { useState, useTransition } from "react";
import { saveGameRanks } from "@/app/admin/actions";
import type { ConfiguredRank, GameRank } from "@/lib/types";
import { ImageDrop } from "../ImageDrop";

/** Edits a game's ranks, lowest first: name, icon, order. */
type Row = GameRank & { key: number; id?: string; archived?: boolean };
export function RankEditor({ gameId, initial }: { gameId: string; initial: ConfiguredRank[] }) {
  const [rows, setRows] = useState<Row[]>(initial.map((r, key) => ({ ...r, key })));
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});
  const [pending, start] = useTransition();
  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, by: number) =>
    setRows((rs) => {
      const a = [...rs];
      const j = i + by;
      if (j < 0 || j >= a.length) return rs;
      [a[i], a[j]] = [a[j], a[i]];
      return a;
    });
  return (
    <form
      className="card form rank-editor"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const result = await saveGameRanks(gameId, rows.map(({ id, name, iconUrl, archived }) => ({ id, name: name.trim(), iconUrl, archived })));
          setMsg(result ?? {});
          if (result?.ranks) setRows(result.ranks.map((r, key) => ({ ...r, key })));
        });
      }}
    >
      {!rows.length && <p className="muted">ยังไม่ได้ตั้งแรงค์ของเกมนี้ เพิ่มแรงค์จากต่ำไปสูงก่อนเปิดรับสมัครเดี่ยว</p>}
      {rows.map((r, i) => (
        <div key={r.key} className="rank-editor-row">
          <strong className="muted">{i + 1}{r.archived && <span className="small"> · ปิดใช้</span>}</strong>
          <input value={r.name} onChange={(e) => set(i, { name: e.target.value })} maxLength={30} required aria-label={`ชื่อแรงค์ที่ ${i + 1}`} placeholder="ชื่อแรงค์" />
          <ImageDrop name={`icon-${r.key}`} value={r.iconUrl} onChange={(v) => set(i, { iconUrl: v })} compact label="ลากรูปไอคอนมาวาง หรือคลิกเลือกไฟล์" />
          <span className="row-actions">
            <button type="button" className="btn btn-sm" onClick={() => move(i, -1)} disabled={i === 0} aria-label="เลื่อนขึ้น">↑</button>
            <button type="button" className="btn btn-sm" onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label="เลื่อนลง">↓</button>
            <button type="button" className="btn btn-sm" onClick={() => r.id ? set(i, { archived: !r.archived }) : setRows((rs) => rs.filter((_, j) => j !== i))}>{r.id ? r.archived ? "เปิดใช้" : "เก็บถาวร" : "ลบ"}</button>
          </span>
        </div>
      ))}
      <div className="row">
        <button type="button" className="btn" onClick={() => setRows((rs) => [...rs, { name: "", iconUrl: null, key: Math.max(-1, ...rs.map((x) => x.key)) + 1 }])}>+ เพิ่มแรงค์</button>
      </div>
      {msg.error && <div className="error">{msg.error}</div>}
      {msg.ok && <div className="success">{msg.ok}</div>}
      <div className="row"><button className="btn btn-primary" disabled={pending}>{pending ? "กำลังบันทึก…" : "บันทึกแรงค์"}</button></div>
    </form>
  );
}
