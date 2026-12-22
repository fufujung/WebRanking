import Link from "@/components/LoadingLink";
import { redirect } from "next/navigation";
import { getMember } from "@/lib/member";
import { getDailyCoinStatus } from "@/app/predict/actions";
import { DailyButton } from "@/app/predict/PredictForms";
import { getMatchAlerts } from "./actions";
import { MatchAlertList } from "./MatchAlertList";

export const metadata = { title: "การแจ้งเตือน", robots: { index: false } };

export default async function NotificationsPage() {
  if (!(await getMember())) redirect("/login?next=%2Fnotifications");

  const [daily, alerts] = await Promise.all([getDailyCoinStatus(), getMatchAlerts()]);
  const dailyDone = "claimed" in daily && daily.claimed;
  const matchAlerts = "data" in alerts ? alerts.data : [];

  return (
    <div className="notifications-page">
      <div className="page-head">
        <h1>การแจ้งเตือน</h1>
      </div>
      {dailyDone && !matchAlerts.length && !("error" in alerts) ? (
        <p className="notification-empty muted" role="status">ไม่มีรายการแจ้งเตือนใหม่</p>
      ) : dailyDone ? null : (
      <section className="card notification-item" aria-labelledby="daily-coin-title">
        <div className="notification-item-details">
          <div className="notification-coin-icon" aria-hidden="true">
            <svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M9 12h6m-3-3v6" />
            </svg>
          </div>
          <div>
            <h2 id="daily-coin-title">เหรียญรายวัน</h2>
            <Link href="/predict" className="muted small">เหรียญสำหรับการทายผล</Link>
          </div>
        </div>
        {"error" in daily ? (
          <div className="notification-item-error">
            <span className="error small" role="alert">{daily.error}</span>
            <a className="btn btn-sm" href="/notifications">ลองอีกครั้ง</a>
          </div>
        ) : (
          <DailyButton amount={daily.amount} claimed={daily.claimed} />
        )}
      </section>
      )}
      {"error" in alerts ? (
        <div className="card notification-item-error match-alerts-error">
          <span className="error small" role="alert">โหลดการแจ้งเตือนแมตช์ไม่สำเร็จ: {alerts.error}</span>
          <a className="btn btn-sm" href="/notifications">ลองอีกครั้ง</a>
        </div>
      ) : matchAlerts.length ? (
        <MatchAlertList alerts={matchAlerts} />
      ) : null}
      <p className="muted small match-alerts-note">แจ้งเตือนเวลาแข่ง ผลสุ่มทีม ห้องแข่ง และ Facebook เพื่อนร่วมทีม จะขึ้นที่นี่ด้วย (รายการที่อ่านแล้วเก็บไว้ 7 วัน)</p>
    </div>
  );
}
