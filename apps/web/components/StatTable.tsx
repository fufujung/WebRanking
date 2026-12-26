"use client";

import { useState } from "react";

import { PlayerLink } from "@/components/ui";
import { sortPlayers, statValue, type PlayerTotals, type SortKey } from "@/lib/leaderSort";

const columns: { key: SortKey; label: string }[] = [
  { key: "games", label: "เกม" },
  { key: "pts", label: "แต้ม" },
  { key: "reb", label: "รีบาวด์" },
  { key: "ast", label: "แอสซิสต์" },
  { key: "blk", label: "บล็อก" },
  { key: "stl", label: "สตีล" },
  { key: "lbr", label: "LBR" },
  { key: "avgRating", label: "เรตติ้งเฉลี่ย" },
  { key: "mvp", label: "MVP" },
];

/** Every player's totals; a column header sorts by it (press again to flip), and totals can switch to per game. */
export function StatTable({ players }: { players: PlayerTotals[] }) {
  const [key, setKey] = useState<SortKey>("pts");
  const [asc, setAsc] = useState(false);
  const [perGame, setPerGame] = useState(false);
  const rows = sortPlayers(players, key, { asc, perGame });
  const pick = (k: SortKey) => {
    if (k === key) setAsc(!asc);
    else {
      setKey(k);
      setAsc(false);
    }
  };
  return (
    <>
      <div className="row" style={{ gap: 8, flexWrap: "wrap", margin: "8px 0" }}>
        <span className="muted small">กดหัวตารางเพื่อเรียง</span>
        <button type="button" className={`btn btn-sm ${perGame ? "" : "btn-primary"}`} aria-pressed={!perGame} onClick={() => setPerGame(false)}>รวมทั้งหมด</button>
        <button type="button" className={`btn btn-sm ${perGame ? "btn-primary" : ""}`} aria-pressed={perGame} onClick={() => setPerGame(true)}>เฉลี่ยต่อเกม</button>
      </div>
      <div className="table-wrap">
        <table className="sortable">
          <thead>
            <tr>
              <th>#</th>
              <th>ผู้เล่น</th>
              <th>ทีม</th>
              {columns.map((c) => (
                <th key={c.key} className="num" aria-sort={c.key === key ? (asc ? "ascending" : "descending") : "none"}>
                  <button type="button" className={`sort-head ${c.key === key ? "active" : ""}`} onClick={() => pick(c.key)}>
                    {c.label}
                    {c.key === key ? (asc ? " ▲" : " ▼") : ""}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((p, i) => (
              <tr key={p.player.id}>
                <td>{i + 1}</td>
                <td><PlayerLink player={p.player} /></td>
                <td className="small">{p.team?.name ?? "-"}</td>
                {columns.map((c) => {
                  const v = statValue(p, c.key, perGame);
                  return (
                    <td key={c.key} className="num">
                      {c.key === key ? <strong>{c.key === "avgRating" && v < 0 ? "-" : v}</strong> : c.key === "avgRating" && v < 0 ? "-" : v}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
