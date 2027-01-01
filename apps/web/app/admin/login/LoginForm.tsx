"use client";

import { useActionState, useState } from "react";
import { login } from "../actions";

export function LoginForm() {
  const [state, action, pending] = useActionState(login, undefined);
  // Kept by hand: the form empties itself after each try, and a helper should only retype the password.
  const [username, setUsername] = useState("");
  return (
    <form action={action} className="form">
      <label>
        ไอดีผู้ช่วย
        <input name="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="เช่น ot-k7m2qd" maxLength={64} />
        <span className="muted small">เจ้าของเว็บเว้นว่างไว้ ใส่แค่รหัสผ่าน</span>
      </label>
      <label>
        รหัสผ่าน
        <input type="password" name="password" required autoFocus autoComplete="current-password" />
      </label>
      {state?.error && <div className="error">{state.error}</div>}
      <button className="btn btn-primary" disabled={pending}>{pending ? "กำลังตรวจสอบ…" : "เข้าสู่ระบบ"}</button>
    </form>
  );
}
