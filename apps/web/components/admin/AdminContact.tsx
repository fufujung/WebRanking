import { apiOrNull } from "@/lib/api";
import { FacebookMark } from "@/components/FacebookMark";
import type { MemberContact } from "@/lib/types";

/** Organizers only: the player's Facebook and phone, read from the Discord account linked to the profile. Never render this for visitors. */
export async function AdminContact({ discordId }: { discordId?: string | null }) {
  if (!discordId) {
    return <div className="admin-contact-box small muted">ช่องทางติดต่อ (เห็นเฉพาะผู้จัด): ยังไม่ได้ผูก Discord จึงยังไม่มี Facebook หรือเบอร์โทร</div>;
  }
  const c = (await apiOrNull<{ data: MemberContact }>(`/members/${encodeURIComponent(discordId)}/contact`))?.data;
  return (
    <div className="admin-contact-box small" aria-label="ช่องทางติดต่อ เห็นเฉพาะผู้จัด">
      <span className="muted">ช่องทางติดต่อ (เห็นเฉพาะผู้จัด):</span>
      {c?.facebookUrl ? (
        <a className="btn btn-sm btn-facebook" href={c.facebookUrl} target="_blank" rel="noopener noreferrer nofollow">
          <FacebookMark /> Facebook
        </a>
      ) : c?.facebook ? (
        <span>FB: {c.facebook}</span>
      ) : (
        <span className="muted">ยังไม่ใส่ Facebook</span>
      )}
      {c?.source === "reserve" && <span className="pill" title="มาจากใบสมัครตัวสำรอง นักกีฬายังไม่ได้บันทึกเอง">จากใบสมัครตัวสำรอง</span>}
      {c?.hideFacebook && <span className="pill" title="นักกีฬาซ่อนจากเพื่อนร่วมทีม">ซ่อนจากทีม</span>}
      {c?.phone && <a className="btn btn-sm" href={`tel:${c.phone}`}>📞 {c.phone}</a>}
      <a className="btn btn-sm" href={`https://discord.com/users/${encodeURIComponent(discordId)}`} target="_blank" rel="noopener noreferrer">Discord</a>
    </div>
  );
}
