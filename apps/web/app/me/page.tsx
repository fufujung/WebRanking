import Link from "@/components/LoadingLink";
import { redirect } from "next/navigation";
import { api, qs } from "@/lib/api";
import { getMember } from "@/lib/member";
import type {
  MyCharacter,
  PendingLink,
  ReservePlayer,
  SpecialSeason,
  GameRank,
  MyCompetition,
  MemberContact,
} from "@/lib/types";
import { siteOrigin } from "@/lib/site";
import { allGames } from "@/lib/games";
import { Avatar } from "@/components/ui";
import { TierBadge } from "@/components/Tier";
import { ContactForm, EditMyPlayer, ReserveForm } from "./MeForms";
import { TeamPanel } from "./TeamPanel";
import { GuildPanel } from "./GuildPanel";
import { memberLogout } from "./actions";
import { DiscordMark } from "@/components/DiscordMark";
import { PlayerRegistrationForm } from "@/components/RegistrationForms";
import { gamePositionText } from "@/lib/solo";
import { RankBadge } from "@/components/RankBadge";
import { MyCompetitionCard } from "./MyCompetitionCard";

export const metadata = { title: "โปรไฟล์ของฉัน", robots: { index: false } };

const ERRORS: Record<string, string> = {
  off: "ระบบเข้าสู่ระบบด้วย Discord ยังไม่เปิด",
  cancelled: "ยกเลิกการเข้าสู่ระบบแล้ว",
  state: "ลิงก์เข้าสู่ระบบหมดอายุ กรุณากดเข้าสู่ระบบใหม่",
  discord: "เชื่อมต่อ Discord ไม่สำเร็จ กรุณาลองใหม่",
};

function RankLine({ p }: { p: MyCharacter }) {
  return (
    <span className="me-rank small">
      {p.game && <span className="pill">{p.game.name}</span>}
      <TierBadge tier={p.tier} size={20} />
      <strong>{p.mmr} MMR</strong>
      {p.rank ? (
        <span>
          อันดับ <strong>#{p.rank}</strong> จาก {p.rankedPlayers} คน
          {p.game ? ` ใน ${p.game.name}` : ""}
        </span>
      ) : (
        <span className="muted">
          ยังไม่ติดอันดับ · แข่งอีก {p.seriesToPlace} ซีรีส์
        </span>
      )}
    </span>
  );
}

export default async function MePage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; joined?: string; game?: string; unlinked?: string; tournament?: string }>;
}) {
  const sp = await searchParams;
  const me = await getMember();
  const error = sp.error ? (ERRORS[sp.error] ?? ERRORS.discord) : null;

  if (!me)
    redirect(
      `/login${sp.error ? `?error=${encodeURIComponent(sp.error)}` : ""}`,
    );

  const [
    { data: mine },
    games,
    { pending },
    { data: competitions },
    { data: contact },
  ] = await Promise.all([
    api<{ data: MyCharacter[] }>(`/members/${me.id}`),
    allGames(),
    api<{ pending: PendingLink[] }>(`/players/discord/${me.id}`),
    api<{ data: MyCompetition[] }>(`/members/${me.id}/registrations`),
    api<{ data: MemberContact }>(`/members/${me.id}/contact`),
  ]);
  const byGame = [...new Map(mine.map((c) => [c.game?.id ?? "unassigned", { id: c.game?.id ?? "unassigned", name: c.game?.name ?? "ยังไม่ระบุเกม" }])).values()];
  for (const t of competitions) {
    const id = t.gameId ?? "unassigned";
    if (!byGame.some((g) => g.id === id)) byGame.push({ id, name: games.find((g) => g.id === id)?.name ?? "ยังไม่ระบุเกม" });
  }
  const selection = byGame.find((g) => g.id === sp.game) ?? byGame[0];
  const selected = games.find((g) => g.id === selection?.id);
  const characters = mine.filter((c) => (c.game?.id ?? "unassigned") === selection?.id);
  const activeGames = games.filter((g) => g.active !== false && !mine.some((p) => p.game?.id === g.id));
  const gameHref = `/me${qs({ game: selection?.id })}`;
  const [origin, reserves, seasons, rankResponse] = await Promise.all([
    characters.length ? siteOrigin() : Promise.resolve(""),
    characters.length ? api<{ data: (ReservePlayer & { player: { gameId: string | null } })[] }>(`/members/${me.id}/reserves`) : Promise.resolve({ data: [] }),
    characters.length ? api<{ data: SpecialSeason[] }>("/special/seasons") : Promise.resolve({ data: [] }),
    characters.length && !selected ? api<{ data: GameRank[] }>(`/members/${me.id}/player-ranks`) : Promise.resolve(null),
  ]);
  const registrations = competitions.filter((t) => (t.gameId ?? "unassigned") === selection?.id);
  const ranks = selected?.ranks ?? rankResponse?.data ?? [];
  const currentReserve = reserves.data.find((r) => (r.player.gameId ?? "unassigned") === selection?.id) ?? null;
  const openSeasons = selected?.showReserve === false ? [] : seasons.data.filter((s) => s.reserveOpen && (!s.gameId || s.gameId === selected?.id)).map(({ id, name }) => ({ id, name }));
  return (
    <div className="me-page">
      <div className="page-head">
        <div className="row">
          <Avatar src={me.avatar} name={me.name} size="lg" round />
          <div>
            <h1>{me.name}</h1>
            <span className="muted small discord-chip">
              {me.testSession ? "บัญชีทดสอบ" : <><DiscordMark /> เข้าสู่ระบบด้วย Discord</>}
            </span>
          </div>
        </div>
      </div>
      {error && (
        <div className="error" style={{ marginBottom: 16 }}>
          {error}
        </div>
      )}
      {sp.joined && (
        <div className="success" style={{ marginBottom: 16 }}>
          เข้าร่วมทีมแล้ว ยินดีต้อนรับ!
        </div>
      )}
      {sp.unlinked && <div className="success" role="status">ยกเลิกการผูกตัวละครแล้ว</div>}

      <section className="me-games" aria-label="เกมของฉัน">
        <h2 style={{ margin: 0 }}>เกมของฉัน</h2>
        {byGame.length === 0 && <p className="muted">ยังไม่มีตัวละครในเกม หากต้องการสมัครแข่งขันหรือจัดการทีม สามารถเพิ่มตัวละครได้</p>}
        {(byGame.length > 0 || activeGames.length > 0) && <nav className="me-game-nav" aria-label="เลือกเกม">
          {byGame.map((g) => { const info = games.find((game) => game.id === g.id); return <Link key={g.id} href={`/me${qs({ game: g.id })}`} className="me-game-option" aria-current={selection?.id === g.id ? "page" : undefined}>
            {info?.logoUrl && <img alt="" src={info.logoUrl} />}{g.name}
          </Link>; })}
          {activeGames.length > 0 && <Link className="me-game-option me-game-add" href={`/me/player${qs({ next: gameHref })}`}>+ เพิ่มตัวละคร / เกม</Link>}
        </nav>}
      </section>

      {characters.length > 0 && (
        <section id="my-teams" className="stack" style={{ marginBottom: 24 }}>
          {characters.map((p) => (
            <div key={p.id} className="card me-player">
              <div className="row between" style={{ marginBottom: 12 }}>
                <Link href={`/players/${p.id}`} className="entity">
                  <Avatar src={p.avatarUrl} name={p.name} round />
                  <span>
                    <strong>{p.name}</strong>
                    <span className="muted small">
                      {" "}
                      ·{" "}
                      {p.uid
                        ? `UID ${p.uid}`
                        : "ยังไม่มี UID"}
                    </span>
                  </span>
                </Link>
                <Link href={`/players/${p.id}`} className="muted small">
                  ดูหน้าโปรไฟล์
                </Link>
              </div>
              <RankLine p={p} />
              <div className="me-competition-summary">
                <div><span className="muted small">แรงค์ในเกม</span><strong>{p.inGameRank ? <RankBadge rank={p.inGameRank} ranks={ranks} /> : "ยังไม่ระบุ"}</strong>{p.inGameRank && !ranks.some((r) => r.name === p.inGameRank) && <span className="muted small">กรุณาเลือกแรงค์ใหม่ก่อนสมัครเดี่ยว</span>}</div>
                {selected?.positions?.length !== 0 && <div><span className="muted small">ตำแหน่ง</span><strong>{gamePositionText(p.role, selected?.positions) ?? "ยังไม่ระบุ"}</strong></div>}
              </div>
              <details className="me-disclosure">
                <summary>ข้อมูลสมัครแข่งขัน</summary>
                <div className="me-disclosure-content"><PlayerRegistrationForm player={p} ranks={ranks} positions={selected?.positions} gameId={p.game?.id} next={gameHref} embedded /></div>
              </details>
              {(selected?.showTeams !== false || p.team) && <details className="me-disclosure">
                <summary>ทีม{p.team ? ` · ${p.team.name}` : ""}</summary>
                <div className="me-disclosure-content"><TeamPanel me={p} inviteBase={origin} /></div>
              </details>}
              {(selected?.showGuilds !== false || p.guild || p.guildInvites.length > 0) && <details className="me-disclosure" open={p.guildInvites.length > 0 && !p.guild ? true : undefined}>
                <summary>
                <span>กิลด์</span>
                {p.guildInvites.length > 0 && !p.guild ? (
                  <span className="pill pill-warn" style={{ marginLeft: 8 }}>
                    มีคำเชิญ {p.guildInvites.length}
                  </span>
                ) : null}
                </summary>
                <div className="me-disclosure-content"><GuildPanel me={p} /></div>
              </details>}
              <details className="me-disclosure">
                <summary>แก้ไขโปรไฟล์</summary>
                <div className="me-disclosure-content"><EditMyPlayer player={{ ...p, team: null }} /></div>
              </details>
            </div>
          ))}
        </section>
      )}
      {characters.length > 0 && (currentReserve || (selected?.showReserve !== false && openSeasons.length > 0)) && (
          <ReserveForm
            key={selection.id}
            anchor
            game={selected ?? null}
            characters={characters}
            current={currentReserve}
            ranks={ranks}
            positions={selected?.positions}
            openSeasons={openSeasons}
          />
      )}
      {(mine.length > 0 || competitions.length > 0) && <ContactForm contact={contact} />}
      {selection && <section className="card stack" style={{ marginBottom: 24 }}>
        <div className="row between"><h2 style={{ margin: 0 }}>การแข่งขันของฉัน</h2>{selection.id !== "unassigned" && <Link className="btn" href={`/tournaments${qs({ game: selection.id })}`}>ดูรายการแข่งขันของเกมนี้</Link>}</div>
        {registrations.length === 0 ? <p className="muted small" style={{ margin: 0 }}>ยังไม่มีรายการแข่งขันที่ลงทะเบียน</p> : <div className="stack">
          {registrations.map((t) => <MyCompetitionCard key={`${t.id}:${sp.tournament === t.id}`} competition={t} expanded={sp.tournament === t.id} hasFacebook={contact.source === "own"} ranks={ranks} positions={selected?.positions} />)}
        </div>}
      </section>}
      {pending.length > 0 && (
        <div className="notice mt" data-pending-links>
          ⏳ รอผู้จัดอนุมัติการผูกตัวละคร:{" "}
          {pending
            .map(
              (l) =>
                `${l.player.name}${l.player.uid ? ` (UID ${l.player.uid})` : ""}`,
            )
            .join(", ")}{" "}
          · อนุมัติแล้วตัวละครจะขึ้นในหน้านี้เอง
        </div>
      )}
      {mine.length > 0 && <p className="muted small mt">
        ชื่อในเกม ทีม และสถิติ อัปเดตจากผลการแข่งและบอท Discord อัตโนมัติ
        ถ้าข้อมูลผิด แจ้งผู้จัดได้เลย
      </p>}
      <form action={memberLogout} className="me-logout"><button className="btn" type="submit">ออกจากระบบ</button></form>
    </div>
  );
}
