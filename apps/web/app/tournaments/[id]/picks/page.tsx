import Link from "@/components/LoadingLink";
import { notFound } from "next/navigation";
import { apiOrNull, PUBLIC } from "@/lib/api";
import type { Draft, DraftCharStat, DraftSlot, TournamentDetail, TournamentDrafts } from "@/lib/types";
import { fmtThaiTime } from "@/lib/format";
import { Avatar, Empty, StatusBadge } from "@/components/ui";
import { AutoRefresh } from "@/components/AutoRefresh";
import { LogoMark } from "@/components/public/LogoMark";

export const metadata = { title: "สถิติตัวละคร" };

function Char({ slot }: { slot: Pick<DraftSlot, "char" | "name" | "kind"> }) {
  const name = slot.name || slot.char;
  return (
    <span className={`pb-char ${slot.kind === "ban" ? "pb-ban" : ""}`} title={slot.kind === "ban" ? `แบน ${name}` : name}>
      <Avatar name={name} />
      <span>{name}</span>
    </span>
  );
}

function Leaders({ title, rows, value }: { title: React.ReactNode; rows: DraftCharStat[]; value: (r: DraftCharStat) => string }) {
  return (
    <div className="card">
      <h3 className="pb-lead-title">{title}</h3>
      {rows.length === 0 ? <p className="muted small">ยังไม่มีข้อมูล</p> : (
        <ol className="pb-leaders">
          {rows.map((r) => (
            <li key={r.char}>
              <span className="entity"><Avatar name={r.name} /><strong>{r.name}</strong></span>
              <span className="muted small nowrap">{value(r)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function TeamName({ name, id, side }: { name: string; id: string | null; side: "A" | "B" }) {
  const cls = side === "A" ? "pb-blue" : "pb-red";
  return id ? <Link href={`/teams/${id}`} className={cls}>{name}</Link> : <span className={cls}>{name}</span>;
}

function DraftRow({ d }: { d: Draft }) {
  const of = (side: "A" | "B", kind: "ban" | "pick") => d.slots.filter((s) => s.side === side && s.kind === kind);
  return (
    <div className="card pb-game">
      <div className="row between">
        <span>
          <TeamName name={d.teamA} id={d.teamAId} side="A" /> <span className="muted">vs</span> <TeamName name={d.teamB} id={d.teamBId} side="B" />
          <span className="badge" style={{ marginLeft: 8 }}>เกม {d.gameNo}</span>
        </span>
        <span className="muted small">
          {d.winner ? <>ชนะ: <strong className={d.winner === "A" ? "pb-blue" : "pb-red"}>{d.winner === "A" ? d.teamA : d.teamB}</strong></> : "ยังไม่มีผล"} · {fmtThaiTime(d.playedAt)}
        </span>
      </div>
      <div className="pb-sides">
        {(["A", "B"] as const).map((side) => (
          <div key={side} className={`pb-side ${side === "A" ? "pb-side-blue" : "pb-side-red"}`}>
            <div className="pb-chars">{of(side, "pick").map((s, i) => <Char key={i} slot={s} />)}</div>
            {of(side, "ban").length > 0 && <div className="pb-chars">{of(side, "ban").map((s, i) => <Char key={i} slot={s} />)}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

export default async function TournamentPicksPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ by?: string }> }) {
  const id = encodeURIComponent((await params).id);
  const byForm = (await searchParams).by === "form";
  const [t, drafts] = await Promise.all([
    apiOrNull<TournamentDetail>(`/tournaments/${id}`, PUBLIC),
    apiOrNull<TournamentDrafts>(`/tournaments/${id}/drafts`, { revalidate: 5 }),
  ]);
  if (!t || !drafts) notFound();
  // Forms of one character (Akashi SP, Akashi Last Game) are merged unless the visitor asks to see each form.
  const hasForms = drafts.data.some((d) => d.slots.some((s) => s.group));
  const chars = hasForms && !byForm ? (drafts.groups ?? drafts.characters) : drafts.characters;
  const hasBans = chars.some((r) => r.bans > 0);
  const fromPictures = drafts.data.some((d) => d.source === "picture");
  const top = (key: "picks" | "bans", filter: (r: DraftCharStat) => boolean = () => true) =>
    [...chars].filter(filter).sort((a, b) => b[key] - a[key]).slice(0, 3);
  // A win rate from a game or two says little: with many games, only characters picked in about 1 game of 7 count.
  const minGames = Math.max(2, Math.round(drafts.games / 7));
  const best = [...chars].filter((r) => r.wins + r.losses >= minGames).sort((a, b) => (b.winRate ?? 0) - (a.winRate ?? 0) || b.wins - a.wins).slice(0, 3);
  const missing = drafts.gamesPlayed - drafts.games;
  return (
    <>
      {t.status === "ONGOING" && <AutoRefresh seconds={10} />}
      <div className="page-head">
        <div>
          <div className="row" style={{ marginBottom: 8 }}>
            <StatusBadge status={t.status} />
            {t.status === "ONGOING" && <span className="badge badge-accent">● อัปเดตสดระหว่างแข่ง</span>}
          </div>
          <h1>สถิติตัวละคร</h1>
          <span className="muted">
            <Link href={`/tournaments/${t.id}`}>{t.name}</Link> · {drafts.games} เกม{drafts.games ? ` · มีผลแล้ว ${drafts.decided}` : ""}
          </span>
          {drafts.games > 0 && (missing > 0 || fromPictures) && (
            <p className="muted small" data-testid="picks-coverage">
              {missing > 0 ? <>นับจาก <strong>{drafts.games} จาก {drafts.gamesPlayed} เกม</strong>ที่แข่ง ({missing} เกมไม่มีข้อมูลตัวละคร)</> : drafts.gamesPlayed === drafts.games ? <>นับครบทุกเกมที่แข่ง</> : <>นับจาก {drafts.games} เกม</>}
              {fromPictures && " · อ่านตัวละครจากรูปผลแข่งที่ทีมส่ง"}
              {!hasBans && " · ยังไม่มีข้อมูลแบน"}
            </p>
          )}
        </div>
      </div>

      {drafts.games === 0 ? (
        <Empty>ยังไม่มีดราฟของรายการนี้ ระหว่างไลฟ์ บอทจะส่งแบน/พิคของแต่ละเกมขึ้นมาที่นี่</Empty>
      ) : (
        <>
          <div className="grid grid-3">
            <Leaders title=" พิคบ่อยสุด" rows={top("picks", (r) => r.picks > 0)} value={(r) => `${r.picks} ครั้ง · ลง ${r.presence}% ของเกม`} />
            {hasBans && <Leaders title=" แบนบ่อยสุด" rows={top("bans", (r) => r.bans > 0)} value={(r) => `${r.bans} ครั้ง · ${r.banRate}%`} />}
            <Leaders title={<><LogoMark /> อัตราชนะสูงสุด (ลง {minGames} เกมขึ้นไป)</>} rows={best} value={(r) => `${r.winRate}% (${r.wins}-${r.losses})`} />
          </div>

          <div className="row between mt">
            <h2 style={{ margin: 0 }}>{byForm && hasForms ? "ทุกร่าง" : "ตัวละครทั้งหมด"}</h2>
            {hasForms && (
              <div className="row" role="group" aria-label="ดูแบบ">
                <Link href={`/tournaments/${t.id}/picks`} className={`btn ${byForm ? "" : "btn-primary"}`} aria-current={!byForm ? "page" : undefined}>ตามตัวละคร</Link>
                <Link href={`/tournaments/${t.id}/picks?by=form`} className={`btn ${byForm ? "btn-primary" : ""}`} aria-current={byForm ? "page" : undefined}>แยกร่าง</Link>
              </div>
            )}
          </div>
          <p className="muted small">
            {hasBans ? "โผล่ในดราฟ = ถูกพิคหรือแบน กี่ % ของเกมทั้งหมด" : "ลงเล่น = อยู่ในกี่ % ของเกม · พิค = จำนวนครั้งที่ถูกเลือก (สองทีมเลือกตัวเดียวกันนับ 2)"} · อัตราชนะนับเฉพาะเกมที่มีผลแล้ว
            {hasForms && !byForm && " · รวมทุกร่างของตัวละคร (เช่น SP, Last Game) กด \"แยกร่าง\" เพื่อดูทีละร่าง"}
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>{byForm ? "ร่าง" : "ตัวละคร"}</th><th className="num">{hasBans ? "โผล่ในดราฟ" : "ลงเล่น"}</th><th className="num">พิค</th>{hasBans && <th className="num">แบน</th>}<th className="num">ชนะ-แพ้</th><th className="num">อัตราชนะ</th></tr>
              </thead>
              <tbody>
                {chars.map((r) => (
                  <tr key={r.char}>
                    <td><span className="entity"><Avatar name={r.name} /><span>{r.name}</span></span></td>
                    <td className="num">
                      {r.presence}%
                      <div className="pb-bar"><span style={{ width: `${Math.min(100, r.presence)}%` }} /></div>
                    </td>
                    <td className="num">{r.picks}{hasBans && <span className="muted small"> ({r.pickRate}%)</span>}</td>
                    {hasBans && <td className="num">{r.bans} <span className="muted small">({r.banRate}%)</span></td>}
                    <td className="num">{r.wins}-{r.losses}</td>
                    <td className="num">{r.winRate === null ? "-" : `${r.winRate}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2 className="mt">ดราฟแต่ละเกม</h2>
          <p className="muted small"><span className="pb-blue">ฝั่งน้ำเงิน</span> / <span className="pb-red">ฝั่งแดง</span> · ตัวสีเทาขีดฆ่า = ตัวที่ถูกแบน</p>
          <div className="stack">{drafts.data.map((d) => <DraftRow key={d.id} d={d} />)}</div>
        </>
      )}
    </>
  );
}
