"use client";

import { startTransition, useActionState, useState } from "react";
import { claimPlayer, leaveMyReserve, saveMyContact, saveMyReserve, updateMyPlayer, type MeState } from "./actions";
import Link from "@/components/LoadingLink";
import { ImageDrop } from "@/components/ImageDrop";
import type { Game, Player, ReservePlayer, GameRank, GamePosition, MemberContact } from "@/lib/types";
import { defaultPositions } from "@/lib/solo";

function useSubmit(action: (s: MeState, f: FormData) => Promise<MeState>) {
  const [state, dispatch, pending] = useActionState<MeState, FormData>(action, undefined);
  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    startTransition(() => dispatch(form));
  };
  return [state, onSubmit, pending] as const;
}

export function ClaimForm({ first, games }: { first: boolean; games: Game[] }) {
  const [state, onSubmit, pending] = useSubmit(claimPlayer);
  return (
    <form id="claim-profile" onSubmit={onSubmit} className="form card claim-form">
      <div>
        <h2 style={{ margin: 0 }}>{first ? "ผูกโปรไฟล์ผู้เล่นของคุณ" : "ผูกตัวละครอื่นเพิ่ม"}</h2>
        <p className="muted small" style={{ margin: 0 }}>
          ใส่ UID ในเกม หากพบโปรไฟล์เดิมที่ยังไม่ผูกบัญชี ระบบจะผูกให้ทันที สถิติและ MMR เดิมยังอยู่ครบ
        </p>
      </div>
      <div className="form-row">
        {games.length === 1 ? <input type="hidden" name="gameId" value={games[0].id} /> : games.length > 1 && (
          <label>
            เกม *
            <select name="gameId" required defaultValue="">
              <option value="" disabled>เลือกเกม</option>
              {games.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </label>
        )}
        <label>UID ในเกม *<input name="uid" required maxLength={40} placeholder="เช่น 812345678" /></label>
        <label>ชื่อในเกม {state?.needsName ? "*" : "(ถ้าสร้างใหม่)"}<input name="name" maxLength={100} required={state?.needsName} autoFocus={state?.needsName} /><span className="muted small">พิมพ์ให้ตรงกับในเกมทุกตัว ภาษาไทยได้</span></label>
      </div>
      {state?.error && <div className="error">{state.error}</div>}
      {state?.ok && <div className="success">{state.ok}</div>}
      <div><button className="btn btn-primary" disabled={pending}>{pending ? "กำลังตรวจสอบ…" : "ผูกโปรไฟล์"}</button></div>
    </form>
  );
}

/** The member's Facebook for teammates: entered once for every game, hidden with one switch. */
export function ContactForm({ contact }: { contact: MemberContact }) {
  const [state, onSubmit, pending] = useSubmit(saveMyContact);
  return (
    <form id="contact" onSubmit={onSubmit} className="form card me-contact">
      <div>
        <h2 style={{ margin: 0 }}>ช่องทางติดต่อ</h2>
        <p className="muted small" style={{ margin: 0 }}>
          เพื่อนร่วมทีมในรายการที่คุณลงแข่งจะเห็นลิงก์ Facebook เพื่อทักคุยกันได้ เบอร์โทรเห็นเฉพาะผู้จัด คนอื่นและหน้าสาธารณะไม่เห็น
        </p>
      </div>
      <label>
        ลิงก์ Facebook
        <input name="facebook" type="text" inputMode="url" autoComplete="url" maxLength={300} defaultValue={contact.facebookUrl ?? ""} placeholder="https://www.facebook.com/ชื่อของคุณ" />
      </label>
      {contact.source === "reserve" && <p className="muted small" style={{ margin: 0 }}>{contact.facebookUrl ? "ดึงมาจากตอนสมัครตัวสำรอง กดบันทึกเพื่อให้เพื่อนร่วมทีมเห็น" : `ตอนสมัครตัวสำรองใส่ไว้ว่า "${contact.facebook}" ซึ่งยังไม่ใช่ลิงก์ ใส่ลิงก์โปรไฟล์เพื่อให้เพื่อนกดทักได้`}</p>}
      <label className="check">
        <input type="checkbox" name="hideFacebook" defaultChecked={contact.hideFacebook} /> ซ่อนจากเพื่อนร่วมทีม
      </label>
      <label>
        เบอร์โทร
        <input name="phone" type="tel" inputMode="tel" autoComplete="tel" maxLength={30} defaultValue={contact.phone ?? ""} placeholder="เช่น 0812345678" />
        <span className="muted small">เห็นเฉพาะผู้จัด เพื่อนร่วมทีมไม่เห็น</span>
      </label>
      {state?.error && <div className="error">{state.error}</div>}
      {state?.ok && <div className="success" role="status">{state.ok}</div>}
      <div><button className="btn btn-primary" disabled={pending}>{pending ? "กำลังบันทึก…" : "บันทึก"}</button></div>
    </form>
  );
}

export function EditMyPlayer({ player }: { player: Player }) {
  const [state, onSubmit, pending] = useSubmit(updateMyPlayer.bind(null, player.id));
  const [avatar, setAvatar] = useState<string | null>(player.avatarUrl);
  return (
    <form onSubmit={onSubmit} className="form">
      <div className="form-row">
        <label>ชื่อเล่น<input name="nickname" maxLength={100} defaultValue={player.nickname ?? ""} /></label>
        <label>ประเทศ<input name="country" maxLength={60} defaultValue={player.country ?? ""} /></label>
      </div>
      <label>
        รูปโปรไฟล์
        <ImageDrop name="avatarUrl" value={avatar} onChange={setAvatar} compact label="ลากรูปมาวาง หรือคลิกเพื่อเลือกไฟล์" />
      </label>
      {state?.error && <div className="error">{state.error}</div>}
      {state?.ok && <div className="success">{state.ok}</div>}
      <div className="row between">
        <button className="btn btn-primary" disabled={pending}>{pending ? "กำลังบันทึก…" : "บันทึก"}</button>
        <Link href={`/me/unlink/${encodeURIComponent(player.id)}`} className="btn btn-sm btn-danger">ยกเลิกการผูก</Link>
      </div>
    </form>
  );
}

/**
 * Sign up as a substitute for a season of the special "เล่นเก่งปากเก่ง" events, or change the details.
 * The details are entered once and kept: signing up for the next season only needs the season picked.
 */
export function ReserveForm({
  characters,
  current,
  ranks,
  positions = defaultPositions,
  game,
  anchor,
  openSeasons,
}: {
  characters: Pick<Player, "id" | "name" | "uid" | "role" | "inGameRank">[];
  current: ReservePlayer | null;
  ranks: GameRank[];
  positions?: GamePosition[];
  /** The game this list is for: each game keeps its own list. */
  game: { id: string; name: string } | null;
  anchor?: boolean;
  /** Seasons taking substitutes now, newest first. */
  openSeasons: { id: string; name: string }[];
}) {
  const [state, onSubmit, pending] = useSubmit(saveMyReserve);
  const [left, setLeft] = useState<MeState>();
  const [leaving, setLeaving] = useState(false);
  const [characterId, setCharacterId] = useState(current?.playerId ?? characters[0]?.id ?? "");
  const character = characters.find((c) => c.id === characterId);
  const initialRole = character?.role ?? (current?.playerId === characterId ? current?.position : null);
  const initialRank = character?.inGameRank ?? (current?.playerId === characterId ? current?.rank : null);
  const joined = current?.seasons ?? [];
  const toJoin = openSeasons.filter((s) => !joined.some((j) => j.id === s.id));
  const leave = async (season?: { id: string; name: string }) => {
    if (!confirm(season ? `ถอนชื่อจากซีซั่น ${season.name}?` : "ถอนชื่อออกจากรายชื่อตัวสำรองทุกซีซั่น?")) return;
    setLeaving(true);
    setLeft(await leaveMyReserve(game?.id ?? null, season?.id ?? null));
    setLeaving(false);
  };
  if (!current && !openSeasons.length)
    return (
      <section className="card" id={anchor ? "reserve" : undefined} data-game={game?.id ?? ""} style={{ marginBottom: 24 }}>
        <h2 style={{ marginTop: 0 }}> ลงชื่อตัวสำรอง: รายการเล่นเก่งปากเก่ง{game ? <span className="muted"> · {game.name}</span> : null}</h2>
        <p className="muted" style={{ margin: 0 }}>ตอนนี้ยังไม่เปิดรับตัวสำรองซีซั่นไหน รอผู้จัดประกาศเปิดรับซีซั่นใหม่นะ</p>
      </section>
    );
  return (
    <form onSubmit={onSubmit} className="form card" id={anchor ? "reserve" : undefined} data-game={game?.id ?? ""} style={{ marginBottom: 24 }}>
      <div>
        <h2 style={{ margin: 0 }}> ลงชื่อตัวสำรอง: รายการเล่นเก่งปากเก่ง{game ? <span className="muted"> · {game.name}</span> : null}</h2>
        <p className="muted small" style={{ margin: 0 }}>
          สมัครแยกแต่ละซีซั่น ผู้จัดจะสุ่มคนจากรายชื่อของซีซั่นนั้นไปช่วยแข่ง ข้อมูลกรอกครั้งเดียวแล้วใช้ต่อได้ทุกซีซั่น
          สถิติและ MMR ของรายการนี้แยกจากรายการหลัก Facebook และเบอร์โทรเห็นเฉพาะผู้จัด
        </p>
      </div>
      {current && (
        <div className="notice small">
          ลงชื่อไว้แล้วด้วย <strong>{current.player.nickname || current.player.name}</strong>
          {current.rank ? ` · แรงค์ ${current.rank}` : " · ยังไม่ได้เลือกแรงค์ เลือกด้านล่างแล้วกดบันทึก"}
          <div className="row" style={{ marginTop: 6, gap: 6 }} data-my-seasons>
            {joined.length ? "ซีซั่นที่สมัครแล้ว:" : "ยังไม่ได้สมัครซีซั่นไหน"}
            {joined.map((s) => (
              <span key={s.id} className="badge" data-season={s.id}>
                {s.name}
                <button type="button" className="link-btn" disabled={leaving} onClick={() => leave(s)} aria-label={`ถอนชื่อจากซีซั่น ${s.name}`} style={{ marginLeft: 6 }}>✕</button>
              </span>
            ))}
          </div>
        </div>
      )}
      {toJoin.length > 0 ? (
        <label>
          สมัครซีซั่น{current ? " (ไม่เลือก = แก้ข้อมูลอย่างเดียว)" : " *"}
          <select name="seasonId" required={!current} defaultValue={current ? "" : toJoin[0].id}>
            {current && <option value="">ไม่สมัครเพิ่ม แก้ข้อมูลอย่างเดียว</option>}
            {toJoin.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      ) : current && openSeasons.length === 0 ? (
        <p className="muted small" style={{ margin: 0 }}>ตอนนี้ยังไม่เปิดรับซีซั่นใหม่ แก้ข้อมูลของคุณได้ตามปกติ</p>
      ) : null}
      <div className="form-row">
        <label>
          ตัวละคร *
          <select name="playerId" required value={characterId} onChange={(e) => setCharacterId(e.target.value)}>
            {characters.map((c) => <option key={c.id} value={c.id}>{c.name}{c.uid ? ` (UID ${c.uid})` : ""}</option>)}
          </select>
        </label>
        {positions.length ? <label>ตำแหน่ง *<select key={characterId} name="position" required defaultValue={positions.some((p) => p.id === initialRole) ? initialRole! : ""}><option value="" disabled>เลือกตำแหน่ง</option>{positions.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label> : <input type="hidden" name="position" value="ALL" />}
        <label>Facebook *<input name="facebook" required minLength={2} maxLength={200} defaultValue={current?.facebook ?? ""} placeholder="ชื่อหรือลิงก์ Facebook" /></label>
        <label>เบอร์โทรศัพท์<input name="phone" maxLength={20} inputMode="tel" defaultValue={current?.phone ?? ""} placeholder="เช่น 0812345678" /></label>
      </div>
      <fieldset className="rank-field">
        <legend>แรงค์ในเกมตอนนี้ *</legend>
        <div className="rank-pick" key={characterId}>
          {ranks.map((r, i) => (
            <label key={r.name}>
              <input type="radio" name="rank" value={r.name} required defaultChecked={initialRank === r.name} />
              {r.iconUrl && <img src={r.iconUrl} alt="" />}
              <span>{r.name}</span>
              {i === 0 && <span className="muted small">ต่ำสุด</span>}
              {i === ranks.length - 1 && ranks.length > 1 && <span className="muted small">สูงสุด</span>}
            </label>
          ))}
        </div>
      </fieldset>
      {(state?.error || left?.error) && <div className="error">{state?.error ?? left?.error}</div>}
      {(state?.ok || left?.ok) && <div className="success">{left?.ok ?? state?.ok}</div>}
      <div className="row">
        <button className="btn btn-primary" disabled={pending || !ranks.length}>{pending ? "กำลังบันทึก…" : current ? "บันทึก" : "ลงชื่อตัวสำรอง"}</button>
        {current && <button type="button" className="btn" disabled={leaving} onClick={() => leave()}>ถอนชื่อทุกซีซั่น</button>}
      </div>
    </form>
  );
}
