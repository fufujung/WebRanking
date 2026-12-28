import type { Metadata } from "next";
import Link from "@/components/LoadingLink";
import { notFound } from "next/navigation";
import { api, apiOrNull } from "@/lib/api";
import { getMember } from "@/lib/member";
import type { FeedbackAnswer, FeedbackStatus } from "@/lib/feedback";
import { FeedbackForm } from "./FeedbackForm";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const s = await apiOrNull<FeedbackStatus>(`/tournaments/${encodeURIComponent((await params).id)}/feedback`).catch(() => null);
  return { title: s ? `ฟีดแบ็ก · ${s.tournament.name}` : "ฟีดแบ็ก" };
}

/** The feedback form after a tournament, for players and viewers. No login needed; a Discord login lets you edit later. */
export default async function FeedbackPage({ params }: { params: Promise<{ id: string }> }) {
  const id = (await params).id;
  const s = await apiOrNull<FeedbackStatus>(`/tournaments/${encodeURIComponent(id)}/feedback`);
  if (!s) notFound();
  const member = await getMember();
  const current = member && s.open ? (await api<{ feedback: FeedbackAnswer | null }>(`/tournaments/${encodeURIComponent(id)}/feedback/members/${member.id}`).catch(() => ({ feedback: null }))).feedback : null;
  const back = `/tournaments/${s.tournament.id}`;

  return (
    <div className="fb-page">
      <div className="page-head">
        <div>
          <Link href={back} className="muted small">← {s.tournament.name}</Link>
          <h1>📝 ฟีดแบ็กทัวร์นาเมนต์</h1>
          <p className="muted" style={{ margin: 0 }}>
            {s.tournament.name} · ใช้เวลาประมาณ 2 นาที ช่วยบอกทีมงานว่าอะไรดีแล้ว อะไรควรปรับ เพื่อซีซั่นหน้าที่ดีกว่าเดิม
          </p>
        </div>
      </div>

      {!s.open ? (
        <div className="notice" role="status">
          {s.over ? "ทัวร์นี้ปิดรับฟีดแบ็กแล้ว ขอบคุณทุกคนที่ช่วยตอบ" : "แบบฟอร์มจะเปิดให้ตอบหลังจบการแข่งขัน"}
          <div className="row" style={{ marginTop: 10 }}>
            <Link className="btn" href={back}>กลับหน้าทัวร์</Link>
          </div>
        </div>
      ) : (
        <div className="card fb-card">
          {current && <div className="notice small" style={{ marginBottom: 14 }}>คุณส่งฟีดแบ็กแล้ว แก้แล้วกดส่งใหม่ได้ คำตอบล่าสุดจะแทนอันเดิม</div>}
          {!member && (
            <p className="muted small" style={{ marginTop: 0 }}>
              ส่งได้เลยโดยไม่ต้องเข้าสู่ระบบ หรือ <a href={`/api/auth/discord?next=${encodeURIComponent(`${back}/feedback`)}`}>เข้าสู่ระบบด้วย Discord</a> เพื่อกลับมาแก้คำตอบภายหลัง
            </p>
          )}
          <FeedbackForm tournamentId={s.tournament.id} member={member ? { name: member.name } : null} current={current} />
        </div>
      )}
    </div>
  );
}
