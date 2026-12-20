import { notFound, redirect } from "next/navigation";
import { api } from "@/lib/api";
import { getMember } from "@/lib/member";
import type { Player } from "@/lib/types";
import { UnlinkConfirmation } from "./UnlinkConfirmation";

export const metadata = { title: "ยืนยันการยกเลิกการผูก", robots: { index: false } };

export default async function UnlinkPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const member = await getMember();
  if (!member) redirect(`/login?next=${encodeURIComponent(`/me/unlink/${encodeURIComponent(id)}`)}`);
  const { data } = await api<{ data: Player[] }>(`/players/discord/${encodeURIComponent(member.id)}`);
  const player = data.find((p) => p.id === id);
  if (!player) notFound();

  return <div className="profile-setup">
    <section className="profile-setup-card" aria-labelledby="unlink-title">
      <div className="profile-setup-heading">
        <div>
          <h1 id="unlink-title">ยืนยันการยกเลิกการผูก</h1>
          <p>ตัวละคร <strong>{player.name}</strong>{player.uid ? ` · UID ${player.uid}` : ""}</p>
        </div>
      </div>
      <p>ตัวละครนี้จะไม่ผูกกับบัญชี Discord ของคุณอีกต่อไป</p>
      <p className="muted small">ข้อมูลตัวละครและสถิติยังคงอยู่ การดำเนินการนี้ไม่ได้ลบบัญชี Discord ของคุณ</p>
      <UnlinkConfirmation id={player.id} />
    </section>
  </div>;
}
