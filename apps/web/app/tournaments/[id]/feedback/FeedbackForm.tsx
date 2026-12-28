"use client";

import { startTransition, useActionState, useState } from "react";
import { sendFeedback, type FeedbackState } from "./actions";
import { channelOptions, nextSeasonOptions, playerQuestions, roleLabel, starWord, viewerQuestions, type FeedbackAnswer, type FeedbackRole } from "@/lib/feedback";

/** Five stars as radio buttons: keyboard and screen readers work as with any radio group. */
function Stars({ name, label, hint, value, onChange, required }: { name: string; label: string; hint?: string; value: number; onChange: (n: number) => void; required?: boolean }) {
  return (
    <fieldset className="fb-question">
      <legend>
        {label}
        {required && " *"}
        {hint && <span className="muted small"> · {hint}</span>}
      </legend>
      <div className="fb-stars" role="radiogroup" aria-label={label}>
        {[1, 2, 3, 4, 5].map((n) => (
          <label key={n} className={`fb-star${n <= value ? " on" : ""}`} title={starWord[n]}>
            <input type="radio" name={name} value={n} checked={value === n} onChange={() => onChange(n)} required={required && n === 1} />
            <span aria-hidden>★</span>
            <span className="sr-only">{n} ดาว ({starWord[n]})</span>
          </label>
        ))}
        <span className="muted small fb-star-word">{value ? starWord[value] : required ? "แตะดาวเพื่อให้คะแนน" : "ข้ามได้"}</span>
        {!required && value > 0 && (
          <button type="button" className="btn btn-sm fb-clear" onClick={() => onChange(0)}>
            ล้าง
          </button>
        )}
      </div>
    </fieldset>
  );
}

export function FeedbackForm({ tournamentId, member, current }: { tournamentId: string; member: { name: string } | null; current: FeedbackAnswer | null }) {
  const [state, dispatch, pending] = useActionState<FeedbackState, FormData>(sendFeedback.bind(null, tournamentId), undefined);
  const [role, setRole] = useState<FeedbackRole | "">(current?.role ?? "");
  const [overall, setOverall] = useState(current?.overall ?? 0);
  const [ratings, setRatings] = useState<Record<string, number>>(current?.ratings ?? {});
  const questions = role === "PLAYER" ? playerQuestions : role === "VIEWER" ? viewerQuestions : [];

  if (state?.ok) {
    return (
      <div className="success fb-thanks" role="status">
        <strong>{state.ok}</strong>
        {member && (
          <p className="small" style={{ margin: "6px 0 0" }}>
            <a href="">แก้ไขคำตอบ</a>
          </p>
        )}
      </div>
    );
  }

  return (
    <form
      className="form fb-form"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        startTransition(() => dispatch(form));
      }}
    >
      <fieldset className="fb-question">
        <legend>คุณเป็น *</legend>
        <div className="fb-roles">
          {(["PLAYER", "VIEWER"] as const).map((r) => (
            <label key={r} className={`chip fb-chip${role === r ? " chip-on" : ""}`}>
              <input type="radio" name="role" value={r} checked={role === r} onChange={() => setRole(r)} required />
              {r === "PLAYER" ? "🏀 " : "📺 "}
              {roleLabel[r]}
            </label>
          ))}
        </div>
      </fieldset>

      {role && (
        <>
          <Stars name="overall" label="ภาพรวมของทัวร์นี้" value={overall} onChange={setOverall} required />

          <div className="fb-group">
            <h3>{role === "PLAYER" ? "ประสบการณ์การแข่ง" : "ประสบการณ์การดู"}</h3>
            <p className="muted small">ให้คะแนนเฉพาะข้อที่ตอบได้ ข้อไหนไม่แน่ใจข้ามได้</p>
            {questions.map((q) => (
              <Stars key={q.key} name={`r_${q.key}`} label={q.label} hint={q.hint} value={ratings[q.key] ?? 0} onChange={(n) => setRatings((x) => ({ ...x, [q.key]: n }))} />
            ))}
          </div>

          {role === "VIEWER" && (
            <fieldset className="fb-question">
              <legend>ดูหรือติดตามจากช่องทางไหน (เลือกได้หลายข้อ)</legend>
              <div className="fb-roles">
                {channelOptions.map((c) => (
                  <label key={c.key} className="chip fb-chip fb-check">
                    <input type="checkbox" name="channels" value={c.key} defaultChecked={current?.channels.includes(c.key)} />
                    {c.label}
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <fieldset className="fb-question">
            <legend>{role === "PLAYER" ? "ซีซั่นหน้าจะมาลงแข่งอีกไหม" : "ซีซั่นหน้าจะมาดูอีกไหม"}</legend>
            <div className="fb-roles">
              {nextSeasonOptions.map((o) => (
                <label key={o.key} className="chip fb-chip fb-check">
                  <input type="radio" name="nextSeason" value={o.key} defaultChecked={current?.nextSeason === o.key} />
                  {role === "PLAYER" ? o.player : o.viewer}
                </label>
              ))}
            </div>
          </fieldset>

          <label>
            ชอบอะไรในทัวร์นี้
            <textarea name="liked" rows={3} maxLength={1000} defaultValue={current?.liked ?? ""} placeholder="เช่น สุ่มทีมสนุก ได้เพื่อนใหม่ ไลฟ์มันส์" />
          </label>
          <label>
            อยากให้ปรับปรุงอะไร
            <textarea name="improve" rows={3} maxLength={1000} defaultValue={current?.improve ?? ""} placeholder="เช่น เวลาแข่ง การนัดห้อง การส่งผล" />
          </label>
          <label>
            ไอเดียสำหรับซีซั่นหน้า
            <textarea name="idea" rows={3} maxLength={1000} defaultValue={current?.idea ?? ""} placeholder="รูปแบบการแข่ง ของรางวัล กิจกรรมที่อยากให้มี" />
          </label>
          <label>
            ชื่อหรือชื่อในเกม (ไม่ใส่ก็ได้)
            <input name="name" maxLength={60} defaultValue={current?.name ?? ""} placeholder="เว้นว่างไว้ถ้าไม่อยากบอกชื่อ" />
          </label>

          {state?.error && <div className="error" role="alert">{state.error}</div>}
          <div className="row">
            <button className="btn btn-primary" type="submit" disabled={pending || !overall}>
              {pending ? "กำลังส่ง…" : current ? "ส่งคำตอบใหม่" : "ส่งฟีดแบ็ก"}
            </button>
            <span className="muted small">{member ? `ส่งในชื่อ Discord ${member.name} (ทีมงานเห็นเฉพาะชื่อ)` : "ไม่ต้องเข้าสู่ระบบก็ส่งได้"}</span>
          </div>
        </>
      )}
    </form>
  );
}
