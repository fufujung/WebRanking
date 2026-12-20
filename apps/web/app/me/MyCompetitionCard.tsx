import Link from "@/components/LoadingLink";
import { Avatar } from "@/components/ui";
import { RankBadge } from "@/components/RankBadge";
import { gamePositionText } from "@/lib/solo";
import type { GamePosition, GameRank, MyCompetition } from "@/lib/types";

export function MyCompetitionCard({ competition: t, expanded, ranks, positions }: {
  competition: MyCompetition;
  expanded: boolean;
  ranks?: GameRank[];
  positions?: GamePosition[];
}) {
  const status = t.placement ? `อันดับ ${t.placement}` : t.status === "COMPLETED" ? "จบการแข่งขัน" : t.status === "ONGOING" ? "กำลังแข่งขัน" : "รอการแข่งขัน";
  const anchor = `competition-${t.id}`;
  if (t.assignment !== "ASSIGNED" || !t.roster.length) {
    const message = t.assignment === "RESERVE" ? "ตัวสำรอง · ยังไม่ได้รับการจัดทีม" : t.assignment === "WAITING" ? "ลงทะเบียนแล้ว · รอประกาศทีม" : t.teamName ? `ทีม ${t.teamName}` : "ลงทะเบียนแล้ว";
    return <div id={anchor} className="row between me-competition-row">
      <div><Link href={`/tournaments/${t.id}`}><strong>{t.name}</strong></Link><div className="muted small">{message}</div></div>
      <span className="muted small">{status}</span>
    </div>;
  }
  return <details id={anchor} className="me-disclosure me-competition-card" open={expanded || undefined}>
    <summary>
      <span><strong>{t.name}</strong><span className="muted small me-competition-subtitle">{t.teamName} · สมาชิก {t.roster.length} คน</span></span>
      <span className="muted small me-competition-status">{status}</span>
    </summary>
    <div className="stack me-disclosure-content me-competition-roster">
      <h3>สมาชิกในทีม</h3>
      {t.roster.map((p) => <div className="me-competition-member" key={p.id}>
        <Avatar src={p.avatarUrl} name={p.name} round />
        <div className="me-competition-member-info">
          <strong>{p.name}{p.isMe && <span className="pill me-competition-self">คุณ</span>}</strong>
          <span className="muted small">{gamePositionText(p.role, positions) ?? p.role ?? "ไม่ระบุตำแหน่ง"} · {p.inGameRank ? <RankBadge rank={p.inGameRank} ranks={ranks} /> : "ไม่ระบุแรงค์"}</span>
        </div>
        {!p.isMe && (p.discordId ? <a className="btn btn-sm" href={`https://discord.com/users/${encodeURIComponent(p.discordId)}`} target="_blank" rel="noopener noreferrer" aria-label={`ติดต่อ ${p.name} ทาง Discord`}>Discord</a> : <span className="muted small">ไม่มี Discord</span>)}
      </div>)}
      <Link className="btn me-competition-detail" href={`/tournaments/${t.id}`}>ดูรายละเอียดการแข่งขัน</Link>
    </div>
  </details>;
}
