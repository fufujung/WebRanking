import { FacebookMark } from "@/components/FacebookMark";
import type { TeamContacts } from "@/lib/types";

/** Organizers: every team's players with Facebook and Discord, to reach an athlete or check a team can talk. */
export function ContactList({ teams }: { teams: TeamContacts[] }) {
  const withFb = teams.reduce((n, t) => n + t.members.filter((m) => m.facebook).length, 0);
  const players = teams.reduce((n, t) => n + t.members.length, 0);
  return (
    <>
      <h2>ช่องทางติดต่อ</h2>
      <p className="muted small">
        นักกีฬาใส่ลิงก์ Facebook เองในหน้า &quot;ของฉัน&quot; หรือคำสั่ง /facebook ใน Discord เพื่อนร่วมทีมเห็นกันเอง (ยกเว้นคนที่กดซ่อน) หน้านี้ผู้จัดเห็นทุกคน · มีเฟซแล้ว {withFb} จาก {players} คน
      </p>
      <div className="stack">
        {teams.map((t) => (
          <section key={t.team.id} className="card admin-contact-team">
            <h3 style={{ margin: 0 }}>{t.team.name}</h3>
            <ul className="admin-contact-list">
              {t.members.map((m) => (
                <li key={m.playerId}>
                  <strong>{m.name}</strong>
                  <span className="admin-contact-links">
                    {m.facebookUrl ? <a className="btn btn-sm btn-facebook" href={m.facebookUrl} target="_blank" rel="noopener noreferrer nofollow"><FacebookMark /> Facebook</a> : m.facebook ? <span className="muted small">FB: {m.facebook}</span> : <span className="muted small">ไม่มี Facebook</span>}
                    {m.hideFacebook && <span className="pill" title="นักกีฬาซ่อนจากเพื่อนร่วมทีม">ซ่อนจากทีม</span>}
                    {m.discordId ? <a className="btn btn-sm" href={`https://discord.com/users/${encodeURIComponent(m.discordId)}`} target="_blank" rel="noopener noreferrer">Discord</a> : <span className="muted small">ไม่มี Discord</span>}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}
