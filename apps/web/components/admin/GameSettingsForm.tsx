"use client";

import { useState, useTransition } from "react";
import { saveGameSettings } from "@/app/admin/actions";
import { defaultPositions } from "@/lib/solo";
import type { Game, GamePosition } from "@/lib/types";
import { ImageDrop } from "../ImageDrop";

export function GameSettingsForm({ game }: { game: Game }) {
  const [logoUrl, setLogo] = useState(game.logoUrl ?? null);
  const [positions, setPositions] = useState<GamePosition[]>(game.positions ?? defaultPositions);
  const [message, setMessage] = useState<{ error?: string; ok?: string }>();
  const [pending, start] = useTransition();
  const update = (id: string, patch: Partial<GamePosition>) => setPositions((rows) => rows.map((r) => r.id === id ? { ...r, ...patch } : r));
  return <form className="card form" onSubmit={(e) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    start(async () => setMessage(await saveGameSettings(game.id, { name: String(form.get("name") ?? ""), logoUrl, active: form.has("active"), showTeams: form.has("showTeams"), showGuilds: form.has("showGuilds"), showReserve: form.has("showReserve"), allowSolo: form.has("allowSolo"), positions })));
  }}>
    <h2>ข้อมูลเกม</h2>
    <div className="form-row">
      <label>ชื่อเกม *<input name="name" defaultValue={game.name} required maxLength={100} /></label>
      <label>โลโก้เกม<ImageDrop name="logoUrl" value={logoUrl} onChange={setLogo} compact label="เลือกโลโก้" /></label>
    </div>
    <label className="check"><input type="checkbox" name="active" defaultChecked={game.active !== false} /> เปิดให้ผูกตัวละครใหม่</label>
    <h2>ฟีเจอร์ที่เปิดให้ผู้เล่นใช้งาน</h2>
    <p className="muted small">ปิดการสมัครใหม่ได้โดยไม่ลบทีม กิลด์ หรือรายชื่อที่มีอยู่</p>
    <div className="row" style={{ flexWrap: "wrap", gap: 20 }}>
      <label className="check"><input type="checkbox" name="showTeams" defaultChecked={game.showTeams !== false} /> ทีม</label>
      <label className="check"><input type="checkbox" name="showGuilds" defaultChecked={game.showGuilds !== false} /> กิลด์</label>
      <label className="check"><input type="checkbox" name="showReserve" defaultChecked={game.showReserve !== false} /> ตัวสำรอง</label>
      <label className="check"><input type="checkbox" name="allowSolo" defaultChecked={game.allowSolo !== false} /> สมัครทัวร์นาเมนต์เดี่ยว</label>
    </div>
    <h2>ตำแหน่งในเกม</h2>
    <p className="muted small">ระบุตำแหน่งที่ใช้ในการจัดทีมเดี่ยว ถ้าเกมไม่มีตำแหน่ง ให้เว้นว่าง ระบบจะจัดทีมตามแรงค์และ MMR</p>
    {positions.map((p) => <div className="game-position-row" key={p.id}>
      <input aria-label="ชื่อตำแหน่ง" placeholder="ชื่อตำแหน่ง" value={p.label} required maxLength={60} onChange={(e) => update(p.id, { label: e.target.value })} />
      <label className="check"><input type="checkbox" checked={p.flexible} onChange={(e) => update(p.id, { flexible: e.target.checked })} /> เล่นได้ทุกตำแหน่ง</label>
      <button className="btn btn-sm" type="button" onClick={() => setPositions((rows) => rows.filter((r) => r.id !== p.id))}>นำออก</button>
    </div>)}
    <div><button className="btn" type="button" disabled={positions.length >= 25} onClick={() => setPositions((rows) => [...rows, { id: crypto.randomUUID(), label: "", flexible: false }])}>+ เพิ่มตำแหน่ง</button></div>
    {message?.error && <div className="error" role="alert">{message.error}</div>}
    {message?.ok && <div className="success" role="status">{message.ok}</div>}
    <div><button className="btn btn-primary" disabled={pending}>{pending ? "กำลังบันทึก…" : "บันทึกการตั้งค่า"}</button></div>
  </form>;
}
