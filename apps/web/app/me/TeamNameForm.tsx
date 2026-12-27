"use client";

import { startTransition, useActionState } from "react";
import { nameMyTeam, type MeState } from "./actions";

/** The captain of a drawn team names it; the name shows on the website and in Discord. */
export function TeamNameForm({ tournamentId, current }: { tournamentId: string; current: string | null }) {
  const [state, dispatch, pending] = useActionState<MeState, FormData>(nameMyTeam.bind(null, tournamentId), undefined);
  return (
    <form
      className="form me-team-name"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        startTransition(() => dispatch(form));
      }}
    >
      <label>
        ตั้งชื่อทีม (หัวหน้าทีม)
        <input name="teamName" required maxLength={30} placeholder={current ?? "เช่น Blue Sharks"} />
        <span className="muted small">ตอนนี้ชื่อ {current ?? "-"} · เปลี่ยนได้จนกว่าแมตช์แรกจะเริ่ม ชื่อใหม่ขึ้นทั้งบนเว็บและใน Discord</span>
      </label>
      {state?.error && <div className="error">{state.error}</div>}
      {state?.ok && <div className="success" role="status">{state.ok}</div>}
      <div><button className="btn btn-primary btn-sm" disabled={pending}>{pending ? "กำลังบันทึก…" : "บันทึกชื่อทีม"}</button></div>
    </form>
  );
}
