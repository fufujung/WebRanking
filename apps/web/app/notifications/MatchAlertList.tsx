"use client";

import Link from "@/components/LoadingLink";
import { useState, useTransition } from "react";
import { FacebookMark } from "@/components/FacebookMark";
import type { MatchAlert, MatchAlertKind } from "@/lib/types";
import { markAlertsRead, openCompetitionAlert } from "./actions";

const ICONS: Record<MatchAlertKind, string> = {
  MATCH_TIME: "⏰",
  MATCH_REMINDER: "🔔",
  TEAM_DRAWN: "🎲",
  RESERVE: "🪑",
  ROOM_READY: "🏀",
  FACEBOOK_ASK: "📘",
  FACEBOOK_ADDED: "📘",
};

const COMPETITION_LABEL: Partial<Record<MatchAlertKind, string>> = { TEAM_DRAWN: "ดูสมาชิกในทีม", RESERVE: "ดูสถานะการแข่งขัน" };

const when = new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const isDiscord = (link: string) => /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\//.test(link);

/** The member's match alerts: unread first in colour, open one to mark it read, or mark all read. */
export function MatchAlertList({ alerts }: { alerts: MatchAlert[] }) {
  const [items, setItems] = useState(alerts);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const unread = items.filter((a) => !a.readAt).length;

  const read = (ids?: string[]) =>
    start(async () => {
      const result = await markAlertsRead(ids);
      if ("error" in result) return setError(result.error);
      setError(undefined);
      const now = new Date().toISOString();
      setItems((list) => list.map((a) => (!ids || ids.includes(a.id) ? { ...a, readAt: a.readAt ?? now } : a)));
      window.dispatchEvent(new Event("notifications-changed"));
    });

  return (
    <section className="match-alerts" aria-labelledby="match-alerts-title">
      <div className="match-alerts-head">
        <h2 id="match-alerts-title">แมตช์ของฉัน{unread ? <span className="match-alerts-unread">{unread} ใหม่</span> : null}</h2>
        {unread > 0 && (
          <button type="button" className="btn btn-sm" disabled={pending} onClick={() => read()}>
            {pending ? "กำลังบันทึก…" : "อ่านทั้งหมดแล้ว"}
          </button>
        )}
      </div>
      {error && <p className="error small" role="alert">{error}</p>}
      <ul className="match-alert-list">
        {items.map((a) => {
          const open = () => {
            if (!a.readAt) read([a.id]);
          };
          return (
            <li key={a.id} className={`card match-alert${a.readAt ? "" : " is-unread"}`}>
              <span className="match-alert-icon" aria-hidden="true">{ICONS[a.kind] ?? "🔔"}</span>
              <div className="match-alert-text">
                <strong>{a.title}</strong>
                <span className="muted small">{a.body}</span>
                <span className="muted small">แจ้งเมื่อ <time dateTime={a.createdAt}>{when.format(new Date(a.createdAt))} น.</time></span>
              </div>
              <div className="match-alert-actions">
                {a.link &&
                  (a.kind === "FACEBOOK_ADDED" && a.link.startsWith("/me?") ? (
                    <form action={openCompetitionAlert}>
                      <input type="hidden" name="id" value={a.id} />
                      <button className="btn btn-sm btn-facebook" type="submit"><FacebookMark /> ดู Facebook เพื่อนร่วมทีม</button>
                    </form>
                  ) : a.kind === "FACEBOOK_ASK" && a.link.startsWith("/me") ? (
                    <Link className="btn btn-sm btn-facebook" href={a.link} onClick={open}><FacebookMark /> ใส่ Facebook ของฉัน</Link>
                  ) : COMPETITION_LABEL[a.kind] && a.link.startsWith("/me?") ? (
                    <form action={openCompetitionAlert}>
                      <input type="hidden" name="id" value={a.id} />
                      <button className="btn btn-sm btn-primary" type="submit">{COMPETITION_LABEL[a.kind]}</button>
                    </form>
                  ) : isDiscord(a.link) ? (
                    <a className="btn btn-sm btn-primary" href={a.link} target="_blank" rel="noopener noreferrer" onClick={open}>
                      เปิดห้องใน Discord<span className="sr-only"> (เปิดแท็บใหม่)</span>
                    </a>
                  ) : a.link.startsWith("/") ? (
                    <Link className="btn btn-sm" href={a.link} onClick={open}>ดูทัวร์นาเมนต์</Link>
                  ) : null)}
                {!a.readAt && (
                  <button type="button" className="btn btn-sm" disabled={pending} onClick={() => read([a.id])}>อ่านแล้ว</button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
