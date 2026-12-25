"use client";

import { startTransition, useActionState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { confirmMyContact, memberLogout, saveMyContact, type MeState } from "@/app/me/actions";
import { FacebookMark } from "@/components/FacebookMark";
import type { MemberContact } from "@/lib/types";

/**
 * When the site requires it, a logged-in member with no way to be reached (no Facebook link of their own and
 * no phone) gets this in front of every page until they save one of the two. Organizers see both; teammates
 * see only the Facebook link.
 */
export function ContactGate({ contact }: { contact: MemberContact }) {
  const router = useRouter();
  const [state, dispatch, pending] = useActionState<MeState, FormData>(saveMyContact, undefined);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  useEffect(() => {
    if (state?.ok) router.refresh();
  }, [state, router]);
  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    startTransition(() => dispatch(form));
  };
  return (
    <div className="contact-gate" role="dialog" aria-modal="true" aria-labelledby="contact-gate-title">
      <form className="form card contact-gate-card" onSubmit={onSubmit}>
        <input type="hidden" name="required" value="1" />
        <div>
          <h2 id="contact-gate-title" style={{ margin: 0 }}>ใส่ช่องทางติดต่อก่อนใช้งานต่อ</h2>
          <p className="muted small" style={{ margin: "6px 0 0" }}>
            ใส่ลิงก์ Facebook หรือเบอร์โทร อย่างใดอย่างหนึ่งก็พอ เพื่อให้ผู้จัดและเพื่อนร่วมทีมติดต่อคุณได้ ใส่ครั้งเดียวใช้ได้ทุกรายการ
          </p>
        </div>
        <label>
          <span className="row" style={{ gap: 6 }}><FacebookMark /> ลิงก์ Facebook</span>
          <input ref={first} name="facebook" type="text" inputMode="url" autoComplete="url" maxLength={300} defaultValue={contact.facebookUrl ?? ""} placeholder="https://www.facebook.com/ชื่อของคุณ" />
          <span className="muted small">เพื่อนร่วมทีมและผู้จัดเห็น · วิธีเอาลิงก์: แอป Facebook → โปรไฟล์ → (…) → คัดลอกลิงก์</span>
        </label>
        <label>
          เบอร์โทร
          <input name="phone" type="tel" inputMode="tel" autoComplete="tel" maxLength={30} defaultValue={contact.phone ?? ""} placeholder="เช่น 0812345678" />
          <span className="muted small">เห็นเฉพาะผู้จัด เพื่อนร่วมทีมไม่เห็น</span>
        </label>
        {state?.error && <div className="error" role="alert">{state.error}</div>}
        <div className="row between">
          <button className="btn btn-primary" disabled={pending}>{pending ? "กำลังบันทึก…" : "บันทึกแล้วใช้งานต่อ"}</button>
          <button className="btn btn-sm" type="button" onClick={() => memberLogout()}>ออกจากระบบ</button>
        </div>
      </form>
    </div>
  );
}

/** A reachable member's page remembers it once, so later pages skip the check. */
export function RememberContact() {
  useEffect(() => {
    void confirmMyContact();
  }, []);
  return null;
}
