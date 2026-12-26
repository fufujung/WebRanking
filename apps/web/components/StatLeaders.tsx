import type { LeaderStat, TournamentLeaders } from "@/lib/types";
import { Empty, PlayerLink } from "@/components/ui";
import { StatTable } from "@/components/StatTable";

const labels: Record<LeaderStat, string> = { pts: "แต้มรวมสูงสุด", reb: "รีบาวด์รวมสูงสุด", ast: "แอสซิสต์รวมสูงสุด", blk: "บล็อกรวมสูงสุด", stl: "สตีลรวมสูงสุด" };
const order: LeaderStat[] = ["pts", "reb", "ast", "blk", "stl"];

/** The tournament's stat leaders and every player's totals over all recorded games. */
export function StatLeaders({ data }: { data: TournamentLeaders | null }) {
  if (!data || data.players.length === 0) return <Empty>ยังไม่มีสถิติรายเกมในรายการนี้</Empty>;
  return (
    <>
      <div className="grid stat-leaders">
        {order.map((stat) => (
          <div key={stat} className="card">
            <h3 style={{ marginTop: 0 }}>{labels[stat]}</h3>
            {data.leaders[stat].length === 0 ? (
              <p className="muted small">ยังไม่มี</p>
            ) : (
              <ol className="leader-list">
                {data.leaders[stat].map((l) => (
                  <li key={l.player.id} className="row between">
                    <span className="row" style={{ gap: 8, minWidth: 0 }}>
                      <span className={`rank rank-${l.place}`}>{l.place}</span>
                      <PlayerLink player={l.player} />
                    </span>
                    <span className="num" title={`${l.games} เกม · เฉลี่ย ${l.perGame} ต่อเกม`}>
                      <strong>{l.value}</strong> <span className="muted small">({l.perGame}/เกม)</span>
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        ))}
      </div>
      <h3 className="mt">สถิติรวมผู้เล่นทั้งรายการ</h3>
      <p className="muted small">รวมทุกเกมที่บันทึกสถิติไว้ แมตช์ที่มีแค่สกอร์ (ไม่มีรูปสกอร์บอร์ด) จะไม่ถูกนับ</p>
      <StatTable players={data.players} />
    </>
  );
}
