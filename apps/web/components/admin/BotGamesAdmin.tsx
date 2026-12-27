"use client";

import { useState, useTransition } from "react";
import Link from "@/components/LoadingLink";
import { confirmBotGames, discardBotGame } from "@/app/admin/actions";
import type { BotGameGroup } from "@/lib/types";

/**
 * Game results the broadcast bot (vMix) sent that are not a match result yet. A finished series whose every row
 * is a sure roster player is recorded by itself; the rest wait here for an organizer to check and confirm.
 */
export function BotGamesAdmin({ tournamentId, groups }: { tournamentId: string; groups: BotGameGroup[] }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ error?: string; ok?: string } | null>(null);
  const run = (fn: () => Promise<{ error?: string; ok?: string } | undefined>) =>
    start(async () => setMessage((await fn()) ?? null));
  const waiting = groups.filter((g) => g.games.some((x) => x.status === "PENDING"));
  if (!waiting.length) return <p className="muted">ไม่มีผลจากบอท vMix ที่รอยืนยัน ผลที่ครบและชื่อตรงรายชื่อทีมจะบันทึกเองอัตโนมัติ</p>;
  return (
    <div className="stack">
      {message?.error && <p className="error">{message.error}</p>}
      {message?.ok && <p className="ok">{message.ok}</p>}
      {waiting.map((g) => {
        const games = g.games.filter((x) => x.status === "PENDING").sort((a, b) => a.gameNo - b.gameNo);
        const key = g.slot?.id ?? "none";
        return (
          <div key={key} className="card">
            <h3>
              {g.slot ? `M${g.slot.number} · ${g.slot.label} · BO${g.slot.bestOf}: ${g.slot.teamA ?? "?"} ${g.live?.scoreA ?? 0} - ${g.live?.scoreB ?? 0} ${g.slot.teamB ?? "?"}` : "ไม่พบแมตช์ในสาย"}
            </h3>
            {g.waiting.length > 0 && (
              <ul className="small warn">
                {g.waiting.map((w) => <li key={w}>{w}</li>)}
              </ul>
            )}
            <div className="table-wrap">
              <table>
                <thead><tr><th>เกม</th><th>สกอร์ (ตามบอท)</th><th>ผู้เล่น</th><th>รูป</th><th></th></tr></thead>
                <tbody>
                  {games.map((x) => (
                    <tr key={x.id}>
                      <td>{x.gameNo}</td>
                      <td>{x.teamA} {x.scoreA} - {x.scoreB} {x.teamB}</td>
                      <td className="small">
                        {x.players.map((p, i) => (
                          <span key={i} className={!p.playerId || p.unsure ? "warn" : undefined}>
                            {i ? " · " : ""}{p.side} {p.name}{!p.playerId ? " (ไม่พบในรายชื่อ)" : p.unsure ? " (?)" : ""} {p.pts}
                          </span>
                        ))}
                        {x.note && !g.slot && <div className="muted">{x.note}</div>}
                      </td>
                      <td>{x.imageUrl ? <a href={x.imageUrl} target="_blank" rel="noopener noreferrer">ดูรูป</a> : "-"}</td>
                      <td>
                        <button type="button" className="btn btn-sm" disabled={pending} onClick={() => confirm(`ลบเกม ${x.gameNo} ออก?`) && run(() => discardBotGame(tournamentId, x.ref))}>
                          ลบ
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {g.slot && g.slot.status !== "PENDING" && Math.max(g.live?.scoreA ?? 0, g.live?.scoreB ?? 0) >= Math.ceil(g.slot.bestOf / 2) && (
              <div className="row">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={pending}
                  onClick={() => {
                    const replace = g.slot!.status === "DONE";
                    if (replace && !confirm("แมตช์นี้มีผลแล้ว แทนที่ด้วยผลจากบอท?")) return;
                    run(() => confirmBotGames(tournamentId, g.slot!.id, replace));
                  }}
                >
                  {pending ? "กำลังบันทึก…" : "ยืนยันเป็นผลแมตช์"}
                </button>
                {g.slot.matchId && <Link className="btn" href={`/admin/matches/${g.slot.matchId}`}>แก้ผลและสถิติ</Link>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
