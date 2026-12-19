import Link from "@/components/LoadingLink";
import { notFound } from "next/navigation";
import { apiOrNull } from "@/lib/api";
import type { Game } from "@/lib/types";
import { RankEditor } from "@/components/admin/RankEditor";
import { GameSettingsForm } from "@/components/admin/GameSettingsForm";
import { requireAdmin } from "@/lib/auth";

export const metadata = { title: "ตั้งค่าเกม" };

export default async function GameRanks({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const game = await apiOrNull<Game>(`/games/${encodeURIComponent((await params).id)}`);
  if (!game) notFound();
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{game.name}</h1>
          <p className="muted" style={{ margin: 0 }}>จัดการข้อมูลเกม ตำแหน่ง และแรงค์สำหรับผู้เล่น</p>
        </div>
        <Link className="btn btn-sm" href="/admin/games">← กลับไปหน้าเกม</Link>
      </div>
      <div className="stack">
        <GameSettingsForm game={game} />
        <section>
          <h2>แรงค์ในเกม</h2>
          <p className="muted small">เรียงจากต่ำไปสูง เก็บถาวรแรงค์ที่เลิกใช้เพื่อรักษาประวัติการสมัคร</p>
          <RankEditor gameId={game.id} initial={game.rankSettings ?? []} />
        </section>
      </div>
    </>
  );
}
