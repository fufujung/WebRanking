"use client";

import { useState, useTransition } from "react";
import { addSoloSubstitute, confirmSolo, drawSolo, removeSoloSignup, setSubstitutesOpen } from "@/app/admin/actions";
import { gamePositionText } from "@/lib/solo";
import type { GamePosition, GameRank, MemberContact, SoloDraw, SoloSignup, SoloView } from "@/lib/types";
import { FacebookMark } from "../FacebookMark";
import { RankBadge } from "../RankBadge";

/** The rank screenshot the player attached, opened in a new tab so organizers can check the rank before the draw. */
const RankProof = ({ url }: { url?: string | null }) => url
  ? <a href={url} target="_blank" rel="noopener" className="rank-proof-link small" title="รูปหน้าแรงค์ที่ผู้เล่นแนบตอนสมัคร">📷 ดูรูปแรงค์</a>
  : <span className="muted small">ไม่มีรูปแรงค์</span>;

const Player = ({ p, ranks, positions }: { p: SoloSignup; ranks: GameRank[]; positions?: GamePosition[] }) => (
  <li className="solo-player">
    <strong className="solo-player-name"><a href={`/admin/players/${encodeURIComponent(p.playerId)}`} target="_blank" rel="noopener" className="solo-name-link" title="เปิดข้อมูลนักกีฬา (Facebook, เบอร์โทร, Discord)">{p.nickname || p.name}</a></strong>
    <div className="solo-player-details">
      {positions?.length !== 0 && <span className="solo-player-detail"><span className="solo-player-label">ตำแหน่ง</span><span>{gamePositionText(p.position, positions) || "—"}</span></span>}
      <span className="solo-player-detail"><span className="solo-player-label">แรงค์</span><RankBadge rank={p.rank} ranks={ranks} /> <RankProof url={p.rankProofUrl} /></span>
      <span className="solo-player-detail"><span className="solo-player-label">MMR</span><span>{p.mmr.toLocaleString()}</span></span>
    </div>
  </li>
);

/** Organizers only: buttons to reach one applicant (their Facebook, phone and Discord). */
function Reach({ s, contacts }: { s: SoloSignup; contacts?: Record<string, MemberContact> }) {
  const c = s.discordId ? contacts?.[s.discordId] : undefined;
  return (
    <span className="admin-contact-links" style={{ marginTop: 4 }}>
      {c?.facebookUrl ? (
        <a className="btn btn-sm btn-facebook" href={c.facebookUrl} target="_blank" rel="noopener noreferrer nofollow"><FacebookMark /> Facebook</a>
      ) : c?.facebook ? (
        <a className="btn btn-sm" href={`https://www.facebook.com/search/top?q=${encodeURIComponent(c.facebook)}`} target="_blank" rel="noopener noreferrer nofollow" title="ใส่เป็นชื่อ กดเพื่อค้นหาใน Facebook"><FacebookMark /> ค้นหา “{c.facebook}”</a>
      ) : (
        <span className="muted small">ยังไม่ใส่ Facebook</span>
      )}
      {c?.phone && <a className="btn btn-sm" href={`tel:${c.phone}`}>📞 {c.phone}</a>}
      {s.discordId && <a className="btn btn-sm" href={`https://discord.com/users/${encodeURIComponent(s.discordId)}`} target="_blank" rel="noopener noreferrer">Discord</a>}
    </span>
  );
}

/** Organizer's side of a SOLO tournament: who signed up, the team draw, and saving the teams. */
export function SoloAdmin({ tournamentId, view, started, finished = false, contacts }: { tournamentId: string; view: SoloView; started: boolean; finished?: boolean; contacts?: Record<string, MemberContact> }) {
  const [draw, setDraw] = useState<SoloDraw | null>(null);
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});
  const [pending, start] = useTransition();
  const roll = () =>
    start(async () => {
      const res = await drawSolo(tournamentId);
      setMsg(res.error ? { error: res.error } : {});
      if (res.draw) setDraw(res.draw);
    });
  const save = () =>
    start(async () => {
      if (!draw) return;
      const teams = draw.teams.map((t) => t.players.map((p) => p.playerId));
      if (view.drawn && !confirm("ต้องการแทนที่ทีมเดิมที่ยืนยันไว้แล้วหรือไม่?")) return;
      let res = await confirmSolo(tournamentId, teams, view.drawn, draw.revision);
      if (res?.needsReplace) {
        if (!confirm("สุ่มทีมไว้แล้ว ต้องการแทนที่ทีมเดิมด้วยชุดนี้?")) return;
        res = await confirmSolo(tournamentId, teams, true, draw.revision);
      }
      setMsg(res ?? {});
      if (!res?.error || res.staleDraw) setDraw(null);
    });
  const count = Math.min(Math.floor(view.signups.length / view.teamSize), view.maxTeams ?? Infinity);
  const reserves = view.signups.length - count * view.teamSize;
  return (
    <div className="card stack solo-admin">
      <div className="row between">
        <div>
          <strong>ลงทะเบียนเดี่ยว {view.signups.length} คน</strong>
          <span className="muted small"> · สุ่มได้ {count} ทีม ทีมละ {view.teamSize} คน{reserves ? ` · สำรอง ${reserves} คน (คนที่ลงหลังสุด)` : ""}</span>
        </div>
        <span className="row">
          {view.drawn && <span className="pill pill-ok">สุ่มทีมแล้ว</span>}
          {!started && (
            <button type="button" className="btn btn-primary" disabled={pending || count < 2} onClick={roll}>
              {pending && !draw ? "กำลังสุ่ม…" : draw ? "🎲 สุ่มใหม่" : view.drawn ? "🎲 สุ่มทีมใหม่" : "🎲 สุ่มทีม"}
            </button>
          )}
        </span>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        ระบบคละทีมตามแรงค์และ MMR{view.positions?.length !== 0 ? " พร้อมจัดตำแหน่งตามที่ตั้งค่าไว้ในเกม" : ""} กดสุ่มใหม่ได้ก่อนยืนยัน
      </p>
      {msg.error && <div className="error">{msg.error}</div>}
      {msg.ok && <div className="success">{msg.ok}</div>}

      {view.drawn && !finished && <Substitutes tournamentId={tournamentId} view={view} contacts={contacts} />}

      {draw && (
        <>
          <div className="grid grid-3 solo-teams">
            {draw.teams.map((t, i) => (
              <div key={i} className="card solo-team">
                <div className="solo-team-header">
                  <strong>ทีม {i + 1}</strong>
                  <span className="muted small">แรงค์รวม {t.rankTotal} <span aria-hidden="true">·</span> MMR เฉลี่ย {t.mmrAverage.toLocaleString()}</span>
                </div>
                <ul>{t.players.map((p) => <Player key={p.playerId} p={p} ranks={view.ranks} positions={view.positions} />)}</ul>
                {!t.positionsOk && <div className="notice small">ตำแหน่งไม่ครบ (คนลงตำแหน่งนี้ไม่พอ)</div>}
              </div>
            ))}
          </div>
          {draw.reserves.length > 0 && (
            <div>
              <strong className="small">สำรอง</strong>
              <ul className="solo-reserves">{draw.reserves.map((p) => <Player key={p.playerId} p={p} ranks={view.ranks} positions={view.positions} />)}</ul>
            </div>
          )}
          <div className="row">
            <button type="button" className="btn btn-primary" disabled={pending} onClick={save}>✓ ยืนยันทีมชุดนี้</button>
            <button type="button" className="btn" disabled={pending} onClick={() => setDraw(null)}>ยกเลิก</button>
          </div>
        </>
      )}

      {view.signups.length > 0 && (
        <details>
          <summary className="small">รายชื่อผู้ลงทะเบียน</summary>
          <div className="table-wrap admin-table" style={{ marginTop: 8 }}>
            <table>
              <thead>
                <tr><th>ผู้เล่น</th><th>ตำแหน่ง</th><th>แรงค์</th><th className="num">MMR</th><th /></tr>
              </thead>
              <tbody>
                {view.signups.map((s) => (
                  <tr key={s.playerId}>
                    <td><a href={`/admin/players/${encodeURIComponent(s.playerId)}`} target="_blank" rel="noopener" className="solo-name-link" title="เปิดข้อมูลนักกีฬา (Facebook, เบอร์โทร, Discord)">{s.nickname || s.name}</a>{s.uid ? <span className="muted small"> · UID {s.uid}</span> : null}<br /><Reach s={s} contacts={contacts} /></td>
                    <td>{view.positions?.length === 0 ? "—" : gamePositionText(s.position, view.positions)}</td>
                    <td><RankBadge rank={s.rank} ranks={view.ranks} /><br /><RankProof url={s.rankProofUrl} /></td>
                    <td className="num">{s.mmr}</td>
                    <td className="right">
                      {(!view.drawn || (!s.onTeam && !finished)) && (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={pending}
                          onClick={() => {
                            if (!confirm(`เอา ${s.name} ออกจากรายชื่อ?`)) return;
                            start(async () => setMsg((await removeSoloSignup(tournamentId, s.playerId)) ?? {}));
                          }}
                        >
                          เอาออก
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}

const emptySub = { name: "", uid: "", server: "", position: "", rank: "", discordId: "" };

/**
 * After the draw: take substitutes. Open sign-ups again (web + Discord), or type a player in by
 * name and UID. Substitutes wait here; swap one into a team in "รายชื่อทีม" > "แก้รายชื่อ".
 * Nothing here changes the teams, seeds or bracket.
 */
function Substitutes({ tournamentId, view, contacts }: { tournamentId: string; view: SoloView; contacts?: Record<string, MemberContact> }) {
  const [form, setForm] = useState({ ...emptySub, position: view.positions?.length ? "" : "ALL" });
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});
  const [pending, start] = useTransition();
  const subs = view.substitutes ?? [];
  const field = (k: keyof typeof emptySub) => ({ value: form[k], onChange: (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value })) });
  const toggle = () => start(async () => setMsg((await setSubstitutesOpen(tournamentId, !view.substitutesOpen)) ?? {}));
  const add = () => {
    if (!form.name.trim() || !form.uid.trim()) return setMsg({ error: "ใส่ชื่อตัวละครและ UID" });
    if (!form.position) return setMsg({ error: "เลือกตำแหน่ง" });
    if (!form.rank) return setMsg({ error: "เลือกแรงค์" });
    if (form.discordId.trim() && !/^\d{5,25}$/.test(form.discordId.trim())) return setMsg({ error: "Discord ID ต้องเป็นตัวเลข (คลิกขวาที่ชื่อใน Discord แล้วเลือก Copy User ID)" });
    start(async () => {
      const res = await addSoloSubstitute(tournamentId, form);
      setMsg(res ?? {});
      if (!res?.error) setForm({ ...emptySub, position: view.positions?.length ? "" : "ALL" });
    });
  };
  return (
    <div className="card stack solo-substitutes" id="substitutes">
      <div className="row between">
        <div>
          <strong>ตัวสำรอง {subs.length} คน</strong>
          <span className="muted small"> · ทีม สาย และซีดไม่เปลี่ยน เปลี่ยนตัวเข้าทีมที่แท็บ &quot;รายชื่อทีม&quot; &gt; &quot;แก้รายชื่อ&quot;</span>
        </div>
        <button type="button" className={`btn ${view.substitutesOpen ? "" : "btn-primary"}`} disabled={pending} onClick={toggle}>
          {view.substitutesOpen ? "🔒 ปิดรับตัวสำรอง" : "📝 เปิดรับสมัครตัวสำรอง"}
        </button>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        {view.substitutesOpen
          ? "ตอนนี้เปิดรับอยู่: ผู้เล่นที่ยังไม่มีทีมกดสมัครเป็นตัวสำรองได้ที่หน้าเว็บรายการ และปุ่ม 🙋 ในประกาศ Discord"
          : "ตอนนี้ปิดรับอยู่: กดเปิดเพื่อให้ผู้เล่นสมัครเองผ่านเว็บและ Discord หรือเพิ่มชื่อเองด้านล่าง"}
      </p>
      {msg.error && <div className="error">{msg.error}</div>}
      {msg.ok && <div className="success">{msg.ok}</div>}
      <details>
        <summary className="small">➕ เพิ่มตัวสำรองเอง (ไม่ต้องสมัครผ่านเว็บ)</summary>
        <div className="form-row" style={{ alignItems: "end", marginTop: 8 }}>
          <label>ชื่อตัวละคร *<input {...field("name")} maxLength={100} /></label>
          <label>UID *<input {...field("uid")} maxLength={40} /></label>
          <label>Server<input {...field("server")} maxLength={40} /></label>
        </div>
        <div className="form-row" style={{ alignItems: "end" }}>
          {view.positions?.length !== 0 && (
            <label>ตำแหน่ง *
              <select {...field("position")}>
                <option value="">เลือก</option>
                {(view.positions ?? []).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </label>
          )}
          <label>แรงค์ *
            <select {...field("rank")}>
              <option value="">เลือก</option>
              {view.ranks.map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}
            </select>
          </label>
          <label>Discord ID (ไม่บังคับ)<input {...field("discordId")} inputMode="numeric" placeholder="เช่น 123456789012345678" /></label>
          <button type="button" className="btn btn-primary" disabled={pending} onClick={add}>{pending ? "กำลังเพิ่ม…" : "เพิ่มตัวสำรอง"}</button>
        </div>
      </details>
      {subs.length > 0 && (
        <div className="table-wrap admin-table">
          <table>
            <thead><tr><th>ตัวสำรอง</th><th>ตำแหน่ง</th><th>แรงค์</th><th /></tr></thead>
            <tbody>
              {subs.map((s) => (
                <tr key={s.playerId}>
                  <td><a href={`/admin/players/${encodeURIComponent(s.playerId)}`} target="_blank" rel="noopener" className="solo-name-link" title="เปิดข้อมูลนักกีฬา (Facebook, เบอร์โทร, Discord)">{s.nickname || s.name}</a>{s.uid ? <span className="muted small"> · UID {s.uid}</span> : null}{s.discordId ? null : <span className="muted small"> · ไม่มี Discord</span>}<br /><Reach s={s} contacts={contacts} /></td>
                  <td>{view.positions?.length === 0 ? "—" : gamePositionText(s.position, view.positions)}</td>
                  <td><RankBadge rank={s.rank} ranks={view.ranks} /><br /><RankProof url={s.rankProofUrl} /></td>
                  <td className="right">
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      disabled={pending}
                      onClick={() => {
                        if (!confirm(`เอา ${s.name} ออกจากตัวสำรอง?`)) return;
                        start(async () => setMsg((await removeSoloSignup(tournamentId, s.playerId)) ?? {}));
                      }}
                    >
                      เอาออก
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
