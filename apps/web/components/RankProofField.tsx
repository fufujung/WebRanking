"use client";

import { useState } from "react";
import { ImageDrop } from "@/components/ImageDrop";

/**
 * The rank screenshot every solo sign-up carries (organizers check it before the draw). Submits as rankProofUrl.
 * When editing, it is only needed with a new rank; the picture already given stays otherwise.
 */
export function RankProofField({ editing = false, current, onChange }: { editing?: boolean; current?: string | null; onChange?: (url: string | null) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  return <div className="rank-proof-field">
    <span>รูปหน้าแรงค์ในเกม{editing ? "" : " *"}</span>
    <ImageDrop name="rankProofUrl" value={url} onChange={(u) => { setUrl(u); onChange?.(u); }} compact label="แคปหน้าจอที่เห็นแรงค์ตอนนี้ ลากมาวาง วาง (Ctrl+V) หรือคลิกเลือกไฟล์" />
    <span className="muted small">{editing ? "แนบใหม่เฉพาะตอนเปลี่ยนแรงค์" : "ต้องแนบทุกครั้งที่สมัคร"} · ผู้จัดใช้ตรวจตอนสุ่มทีม</span>
    {editing && current && !url && <a className="small" href={current} target="_blank" rel="noreferrer">ดูรูปแรงค์ที่แนบไว้</a>}
  </div>;
}
