"use client";

import { useActionState } from "react";
import { editSoloSignup } from "@/app/tournaments/[id]/joinActions";
import type { GamePosition, SoloSignup } from "@/lib/types";
import { RankProofField } from "./RankProofField";

/** The player's own solo sign-up, editable until the organizer draws the teams. */
export function SoloSignupEdit({ id, signup, positions, ranks }: { id: string; signup: Pick<SoloSignup, "playerId" | "name" | "position" | "rank" | "rankProofUrl">; positions: GamePosition[]; ranks: string[] }) {
  const [state, action, pending] = useActionState(editSoloSignup.bind(null, id), undefined);
  return <details className="me-disclosure solo-signup-edit" open={state ? true : undefined}>
    <summary>แก้ไขข้อมูลการสมัคร</summary>
    <form action={action} className="form" key={state?.values ? JSON.stringify(state.values) : "saved"}>
      <input type="hidden" name="playerId" value={signup.playerId} />
      <label>ชื่อในเกม<input name="name" defaultValue={state?.values?.name ?? signup.name} maxLength={100} required /><span className="muted small">ให้ตรงกับในเกมตอนนี้ทุกตัว ภาษาไทยได้ ระบบใช้จับคู่แต้มรายคน</span></label>
      {positions.length ? <label>ตำแหน่ง<select name="position" defaultValue={state?.values?.position ?? signup.position}>{positions.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label> : <input type="hidden" name="position" value="ALL" />}
      <label>แรงค์ในเกม<select name="rank" defaultValue={state?.values?.rank ?? signup.rank}>{ranks.map((r) => <option key={r} value={r}>{r}</option>)}</select></label>
      <RankProofField editing current={signup.rankProofUrl} />
      <p className="muted small">แก้ได้จนกว่าผู้จัดจะสุ่มทีม · เปลี่ยน UID ติดต่อผู้จัด</p>
      {state?.error && <p role="alert" className="error">{state.error}</p>}
      {state?.ok && <p role="status" className="success">{state.ok}</p>}
      <button className="btn btn-primary" disabled={pending}>{pending ? "กำลังบันทึก…" : "บันทึก"}</button>
    </form>
  </details>;
}
