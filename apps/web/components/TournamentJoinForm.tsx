"use client";

import Link from "@/components/LoadingLink";
import { useActionState, useState } from "react";
import { joinTournament } from "@/app/tournaments/[id]/joinActions";
import { defaultPositions } from "@/lib/solo";
import type { GamePosition, MyCharacter, SoloSignup } from "@/lib/types";
import { SoloSignupEdit } from "./SoloSignupEdit";
import { RankProofField } from "./RankProofField";

type JoinCharacter = Pick<MyCharacter, "id" | "name" | "role" | "inGameRank" | "team">;

export function TournamentJoinForm({ id, solo, characters, ranks, positions = defaultPositions, registered, drawn, substitute = false, canWithdraw, closed, rosterMin, rosterMax, gameId, mySignup, canEdit, facebook = "", hasPhone = false }: {
  id: string; solo: boolean; characters: JoinCharacter[]; ranks: string[]; positions?: GamePosition[]; registered: boolean; drawn: boolean; substitute?: boolean; canWithdraw: boolean; closed: string | null; rosterMin: number; rosterMax: number; gameId?: string | null; mySignup?: SoloSignup | null; canEdit?: boolean; facebook?: string; hasPhone?: boolean;
}) {
  const [playerId, setPlayerId] = useState(characters[0]?.id ?? "");
  const [state, action, pending] = useActionState(joinTournament.bind(null, id, solo), undefined);
  const [selected, setSelected] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const player = characters.find((p) => p.id === playerId);
  const team = player?.team;
  const members = team?.members ?? [];
  const needsSelection = !solo && members.length > rosterMax;
  const picked = needsSelection ? [playerId, ...selected.filter((v) => v !== playerId)] : members.map((p) => p.id);
  // Solo: the rank is picked again with a screenshot every time (ranks change between tournaments); the position starts from the saved one.
  const [proof, setProof] = useState<string | null>(null);
  const savedPosition = positions.some((p) => p.id === player?.role) ? player!.role! : "";
  const params = new URLSearchParams({ next: `/tournaments/${id}` });
  if (gameId) params.set("gameId", gameId);
  if (playerId) params.set("playerId", playerId);
  const setup = `/me/player?${params}`;
  const succeeded = !state?.left && (registered || Boolean(state?.ok));
  const tooSmall = !solo && members.length < rosterMin;
  const validSelection = picked.length >= rosterMin && picked.length <= rosterMax;
  return <div className="stack">
    {succeeded ? <p role="status" className="success">Join success / สมัครสำเร็จแล้ว{solo ? (substitute ? " · เป็นตัวสำรอง รอผู้จัดเรียกเข้าทีม" : drawn ? " · ยืนยันทีมแล้ว" : " · รอผู้จัดสุ่มทีม") : ""}</p> : closed ? <>
      {closed !== "ปิดรับสมัคร" && <p role="status" className="notice">{closed}</p>}
      <button type="button" className="btn btn-primary tournament-join-closed" disabled>ปิดรับสมัคร</button>
    </> : <>
      {!characters.length ? <div><p>ยังไม่มีตัวละครสำหรับเกมนี้</p><Link className="btn btn-primary" href={setup}>กรอกข้อมูลผู้เล่น</Link></div> : <form action={action} className="form tournament-join-form">
        {characters.length > 1 ? <label>ตัวละครที่จะใช้สมัคร<select name="playerId" value={playerId} onChange={(e) => { setPlayerId(e.target.value); setSelected([]); }}>{characters.map((p) => <option key={p.id} value={p.id}>{p.name}{p.team ? ` · ${p.team.name}` : ""}</option>)}</select></label> : <><input type="hidden" name="playerId" value={playerId} /><p className="muted">ผู้เล่น: {player?.name}</p></>}
        {!solo && team && <div className="join-team-summary">
          <div className="row between"><h3>ทีมของฉัน · {team.name}</h3><Link href="/me#my-teams" className="btn btn-sm">จัดการทีม</Link></div>
          <p className="muted small">{members.length} คน · รายการรับ {rosterMin}–{rosterMax} คนต่อทีม{team.isCaptain ? " · คุณเป็นหัวหน้าทีม" : ""}</p>
          {needsSelection && team.isCaptain && <p>เลือกผู้เข้าแข่ง {rosterMin}–{rosterMax} คน รวมคุณด้วย</p>}
          <ul className="join-roster">{members.map((m) => <li key={m.id}>{needsSelection && team.isCaptain ? <label><input type="checkbox" checked={m.id === playerId || selected.includes(m.id)} disabled={m.id === playerId} onChange={(e) => setSelected(e.target.checked ? [...selected, m.id] : selected.filter((v) => v !== m.id))} />{m.nickname || m.name}{m.captain ? " · หัวหน้า" : ""}</label> : <span>{m.nickname || m.name}{m.captain ? " · หัวหน้า" : ""}</span>}</li>)}</ul>
          {needsSelection && picked.map((pid) => <input key={pid} type="hidden" name="playerIds" value={pid} />)}
          {tooSmall && <p role="status">ทีมยังขาดอีก {rosterMin - members.length} คน เชิญเพื่อนก่อนสมัคร</p>}
          {team.isCaptain && team.inviteCode && <div className="invite-box"><label>ลิงก์เชิญเข้าทีม<input readOnly aria-label="ลิงก์เชิญเข้าทีม" value={`/join/${team.inviteCode}`} onFocus={(e) => e.currentTarget.select()} /></label><button type="button" className="btn" onClick={async () => { try { await navigator.clipboard.writeText(`${window.location.origin}/join/${team.inviteCode}`); setCopied(true); setCopyError(""); } catch { setCopyError("คัดลอกไม่ได้ ใช้รหัสเชิญที่แสดงแทน"); } }}>{copied ? "คัดลอกแล้ว" : "คัดลอกลิงก์เชิญ"}</button><span className="muted small">รหัส {team.inviteCode}</span>{copyError && <p role="alert">{copyError}</p>}</div>}
        </div>}
        {substitute && <p className="notice small">ผู้จัดสุ่มทีมแล้ว ตอนนี้รับสมัครตัวสำรอง ถ้ามีคนในทีมถอนตัว ผู้จัดจะเรียกตัวสำรองเข้าทีม</p>}
        {state?.error && <p role="alert" className="error">{state.error}</p>}
        {solo && !ranks.length ? <p className="notice">ผู้จัดยังไม่ได้ตั้งแรงค์ของเกมนี้</p> : !solo && !team ? <div><p>คุณยังไม่มีทีม สร้างทีมและเชิญเพื่อนเพื่อสมัครรายการนี้</p><Link href={`/teams/new?tournamentId=${id}`} className="btn btn-primary">สร้างทีม</Link></div> : !solo && !team?.isCaptain ? <p className="notice">ให้หัวหน้าทีมกด Join Tournament เพื่อสมัครทั้งทีม</p> : <>
          {solo && <>
            {positions.length ? <label>ตำแหน่งที่เล่น *
              <select key={playerId} name="position" required defaultValue={savedPosition}>
                <option value="" disabled>เลือกตำแหน่ง</option>
                {positions.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </label> : <input type="hidden" name="position" value="ALL" />}
            <fieldset className="rank-field">
              <legend>แรงค์ในเกมตอนนี้ *</legend>
              <p className="muted small">เลือกใหม่ทุกครั้งที่สมัคร{player?.inGameRank ? ` (ครั้งก่อน: ${player.inGameRank})` : ""}</p>
              <div className="rank-pick">{ranks.map((r) => <label key={r}><input type="radio" name="rank" value={r} required /><span>{r}</span></label>)}</div>
            </fieldset>
            <RankProofField onChange={setProof} />
          </>}
          <label className="join-facebook">ลิงก์ Facebook ของคุณ *
            <input name="facebook" type="text" inputMode="url" autoComplete="url" required maxLength={300} defaultValue={facebook} placeholder="https://www.facebook.com/ชื่อของคุณ" />
            <span className="muted small">เพื่อนร่วมทีมจะเห็นลิงก์นี้ไว้ทักคุยกัน คนอื่นไม่เห็น (ซ่อนได้ที่หน้า &quot;ของฉัน&quot;)</span>
          </label>
          {hasPhone ? <p className="muted small">เบอร์โทรที่บันทึกไว้ใช้ติดต่อคุณได้ (แก้ได้ที่หน้า &quot;ของฉัน&quot;)</p> : <label className="join-phone">เบอร์โทรของคุณ *
            <input name="phone" type="tel" inputMode="tel" autoComplete="tel" required maxLength={30} placeholder="เช่น 0812345678" />
            <span className="muted small">ผู้จัดใช้ติดต่อคุณ เพื่อนร่วมทีมและคนอื่นไม่เห็น ใส่ครั้งเดียว ครั้งหน้าไม่ต้องใส่ใหม่</span>
          </label>}
          <button className="btn btn-primary" disabled={pending || Boolean(closed) || tooSmall || (!solo && !validSelection) || (solo && !proof)}>{pending ? "กำลังสมัคร…" : substitute ? "สมัครเป็นตัวสำรอง" : "Join Tournament"}</button>
        </>}
      </form>}
    </>}
    {succeeded && solo && canEdit && mySignup && <SoloSignupEdit id={id} signup={mySignup} positions={positions} ranks={ranks} />}
    {succeeded && <><Link href={solo ? "#signups" : "/me#my-teams"}>ดู{solo ? "รายชื่อผู้สมัคร" : "ทีมของฉัน"}</Link>{solo && canWithdraw && <form action={action}><input type="hidden" name="intent" value="leave" /><button className="btn" disabled={pending}>{pending ? "กำลังถอนชื่อ…" : "ถอนชื่อ"}</button></form>}{state?.error && <p role="alert" className="error">{state.error}</p>}</>}
  </div>;
}
