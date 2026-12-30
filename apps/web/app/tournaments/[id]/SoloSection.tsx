import Link from "@/components/LoadingLink";
import { api } from "@/lib/api";
import { getMember } from "@/lib/member";
import { gamePositionText } from "@/lib/solo";
import type { MyCharacter, SoloView, TournamentDetail } from "@/lib/types";
import { SoloForm } from "./SoloForm";
import { RankBadge } from "@/components/RankBadge";
import { Avatar, Empty } from "@/components/ui";
import { Fold } from "@/components/Fold";
/** Solo roster and explicit signup edits; the main Join action lives near the tournament title. */
export async function SoloSection({ t }: { t: TournamentDetail }) {
  const [solo, me] = await Promise.all([api<SoloView>(`/tournaments/${t.id}/solo`), getMember()]);
  const current = solo.signups.find((s) => s.discordId === me?.id);
  const mine = current && me ? (await api<{ data: MyCharacter[] }>(`/members/${me.id}`)).data.filter((p) => !t.gameId || !p.game || p.game.id === t.gameId) : [];
  const teams = solo.drawn ? t.teams.length : Math.min(Math.floor(solo.signups.length / solo.teamSize), solo.maxTeams ?? Infinity);
  const reserves = Math.max(0, solo.signups.length - teams * solo.teamSize);
  return (
    <section className="mt solo-section">
      {current && mine.length > 0 && ((solo.registrationOpen && !solo.drawn && t.status !== "COMPLETED" && t.bracketStatus !== "LIVE" && t.bracketStatus !== "DONE") || (solo.substitutesOpen && !current.onTeam)) && <details className="card"><summary>แก้ไขข้อมูลการสมัครเดี่ยว</summary><SoloForm tournamentId={t.id} ranks={solo.ranks} positions={solo.positions} current={{ playerId: current.playerId, position: current.position, rank: current.rank, rankProofUrl: current.rankProofUrl }} characters={mine.map((p) => ({ id: p.id, label: `${p.name}${p.uid ? ` (UID ${p.uid})` : ""}` }))} /></details>}
      {solo.drawn && (solo.substitutesOpen || (solo.substitutes?.length ?? 0) > 0) && (
        <Fold id="substitutes" title="ตัวสำรอง" count={`${solo.substitutes?.length ?? 0} คน${solo.substitutesOpen ? " · เปิดรับสมัครตัวสำรอง" : ""}`}>
          <p className="muted small">ผู้จัดสุ่มทีมแล้ว ตัวสำรองยังไม่มีทีม ถ้ามีคนในทีมถอนตัว ผู้จัดจะเรียกตัวสำรองเข้าแทน</p>
          {solo.substitutes?.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>#</th><th>ผู้เล่น</th><th>ตำแหน่ง</th><th>แรงค์</th></tr>
                </thead>
                <tbody>
                  {solo.substitutes.map((s, i) => (
                    <tr key={s.playerId} className={s.discordId && s.discordId === me?.id ? "row-me" : undefined}>
                      <td className="muted">{i + 1}</td>
                      <td>
                        <Link href={`/players/${s.playerId}`} className="entity">
                          <Avatar src={s.avatarUrl} name={s.name} round />
                          <span>{s.nickname || s.name}</span>
                        </Link>
                      </td>
                      <td>{solo.positions?.length === 0 ? "—" : gamePositionText(s.position, solo.positions)}</td>
                      <td><RankBadge rank={s.rank} ranks={solo.ranks} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <Empty>ยังไม่มีตัวสำรอง</Empty>}
        </Fold>
      )}
      {solo.signups.length === 0 ? (
        <><h2 className="mt">ผู้ลงทะเบียน (0 คน)</h2><Empty>ยังไม่มีคนลงทะเบียน</Empty></>
      ) : (
        <Fold id="signups" title="ผู้ลงทะเบียน" count={`${solo.signups.length} คน${teams > 0 ? ` · ได้ ${teams} ทีม` : ""}${reserves ? ` · สำรอง ${reserves}` : ""}`}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>#</th><th>ผู้เล่น</th><th>ตำแหน่ง</th><th>แรงค์</th></tr>
            </thead>
            <tbody>
              {solo.signups.map((s, i) => (
                <tr key={s.playerId} className={s.discordId && s.discordId === me?.id ? "row-me" : undefined}>
                  <td className="muted">{i + 1}</td>
                  <td>
                    <Link href={`/players/${s.playerId}`} className="entity">
                      <Avatar src={s.avatarUrl} name={s.name} round />
                      <span>{s.nickname || s.name}</span>
                    </Link>
                  </td>
              <td>{solo.positions?.length === 0 ? "—" : gamePositionText(s.position, solo.positions)}</td>
                  <td><RankBadge rank={s.rank} ranks={solo.ranks} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </Fold>
      )}
    </section>
  );
}
