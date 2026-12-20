"use client";

import { useActionState } from "react";
import Link from "@/components/LoadingLink";
import { confirmUnlinkPlayer } from "@/app/me/actions";

export function UnlinkConfirmation({ id }: { id: string }) {
  const [state, action, pending] = useActionState(confirmUnlinkPlayer.bind(null, id), undefined);
  return <form action={action}>
    {state?.error && <p role="alert" className="error">{state.error}</p>}
    <div className="profile-setup-actions">
      <Link href="/me" className="btn">ยกเลิก</Link>
      <button type="submit" className="btn btn-danger" disabled={pending}>
        {pending ? "กำลังยกเลิกการผูก…" : "ยืนยันยกเลิกการผูก"}
      </button>
    </div>
  </form>;
}
