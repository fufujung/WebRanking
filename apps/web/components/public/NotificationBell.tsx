"use client";

import Link from "@/components/LoadingLink";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { getDailyCoinStatus } from "@/app/predict/actions";
import { getUnreadAlertCount } from "@/app/notifications/actions";

export function NotificationBell() {
  const path = usePathname();
  const [count, setCount] = useState(0);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const [daily, alerts] = await Promise.all([getDailyCoinStatus(), getUnreadAlertCount()]);
        // The unclaimed daily coins count as one, plus each unread match alert.
        if (active) setCount(("claimed" in daily && !daily.claimed ? 1 : 0) + alerts);
      } catch { /* Keep the last known count during a network error. */ }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("notifications-changed", refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("notifications-changed", refresh);
      window.clearInterval(timer);
    };
  }, [path]);

  return (
    <Link
      href="/notifications"
      className="tr-notification-bell"
      title="การแจ้งเตือน"
      aria-current={path === "/notifications" ? "page" : undefined}
      aria-label={count ? `การแจ้งเตือน ${count} รายการ` : "การแจ้งเตือน"}
    >
      <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
        <path d="M10 21h4" />
      </svg>
      {count > 0 && <span className="tr-notification-count" aria-hidden="true">{count > 99 ? "99+" : count}</span>}
    </Link>
  );
}
