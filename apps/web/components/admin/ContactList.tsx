"use client";

import { useState } from "react";
import { FacebookMark } from "@/components/FacebookMark";
import type { TeamContacts } from "@/lib/types";

/** Organizers: every team's players with Facebook and Discord, to reach an athlete or check a team can talk. */
export function ContactList({ teams }: { teams: TeamContacts[] }) {
  const [q, setQ] = useState("");
  const withFb = teams.reduce((n, t) => n + t.members.filter((m) => m.facebookUrl).length, 0);
  const players = teams.reduce((n, t) => n + t.members.length, 0);
  const term = q.trim().toLowerCase();
  // A team name match shows the whole team; otherwise only the players whose name matches.
  const shown = term
    ? teams
        .map((t) => (t.team.name.toLowerCase().includes(term) ? t : { ...t, members: t.members.filter((m) => m.name.toLowerCase().includes(term)) }))
        .filter((t) => t.members.length)
    : teams;
  return (
    <>
      <h2>ช่องทางติดต่อนักกีฬา</h2>
      <p className="muted small">
        กดปุ่ม Facebook หรือ Discord ข้างชื่อเพื่อทักนักกีฬาได้เลย คนที่ยังไม่ใส่ Facebook ทักทาง Discord หรือโทรได้ (เบอร์โทรเห็นเฉพาะผู้จัด) · มีเฟซแล้ว {withFb} จาก {players} คน · หน้านี้ผู้จัดเห็นทุกคน (รวมคนที่ซ่อนจากทีม) นักกีฬาเห็นเฉพาะเพื่อนร่วมทีม
      </p>
      <input
        className="input admin-contact-search"
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="ค้นหาชื่อนักกีฬาหรือชื่อทีม…"
        aria-label="ค้นหาชื่อนักกีฬาหรือชื่อทีม"
      />
      <div className="stack">
        {!shown.length && <p className="muted small">ไม่พบชื่อนี้</p>}
        {shown.map((t) => (
          <section key={t.team.id} className="card admin-contact-team">
            <h3 style={{ margin: 0 }}>{t.team.name}</h3>
            <ul className="admin-contact-list">
              {t.members.map((m) => (
                <li key={m.playerId}>
                  <strong>{m.name}</strong>
                  <span className="admin-contact-links">
                    {m.facebookUrl ? <a className="btn btn-sm btn-facebook" href={m.facebookUrl} target="_blank" rel="noopener noreferrer nofollow"><FacebookMark /> Facebook</a> : m.facebook ? <span className="muted small">FB: {m.facebook}</span> : <span className="muted small">ยังไม่ใส่ Facebook</span>}
                    {m.hideFacebook && <span className="pill" title="นักกีฬาซ่อนจากเพื่อนร่วมทีม">ซ่อนจากทีม</span>}
                    {m.phone && <a className="btn btn-sm" href={`tel:${m.phone}`} title="เบอร์โทร (เห็นเฉพาะผู้จัด)">📞 {m.phone}</a>}
                    {m.discordId ? <a className="btn btn-sm" href={`https://discord.com/users/${encodeURIComponent(m.discordId)}`} target="_blank" rel="noopener noreferrer">Discord</a> : <span className="muted small">ไม่มี Discord</span>}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}
