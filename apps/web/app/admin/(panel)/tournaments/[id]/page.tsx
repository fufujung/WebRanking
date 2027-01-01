import { SpecialTeamEditor, type SpecialTeamsView } from "@/components/admin/SpecialTeamEditor";
import Link from "@/components/LoadingLink";
import { notFound } from "next/navigation";
import { api, apiOrNull, qs } from "@/lib/api";
import { fetchAll } from "@/lib/fetchAll";
import type {
  Bracket,
  GameRank,
  Market,
  OpenableMarket,
  ReservePlayer,
  SeasonView,
  SoloView,
  Story,
  Team,
  TournamentDetail,
  TeamContacts,
  MemberContact,
} from "@/lib/types";
import { PredictControls } from "@/components/admin/PredictControls";
import { StoryEditor } from "@/components/admin/StoryEditor";
import { TournamentForm } from "@/components/admin/TournamentForm";
import { EntryManager } from "@/components/admin/EntryManager";
import { DeleteButton } from "@/components/admin/DeleteButton";
import { BracketAdmin } from "@/components/admin/BracketAdmin";
import { RosterManager } from "@/components/admin/RosterManager";
import { allGames } from "@/lib/games";
import { allSeasons } from "@/lib/seasons";
import { SoloAdmin } from "@/components/admin/SoloAdmin";
import { PickTeam, type Candidate } from "@/components/admin/PickPlayers";
import { requireAdmin } from "@/lib/auth";
import { AdminTabs, type AdminTab } from "@/components/admin/AdminTabs";
import { ReserveDraw } from "@/components/admin/ReserveDraw";
import { TournamentLifecycle } from "@/components/admin/TournamentLifecycle";
import { ContactList } from "@/components/admin/ContactList";
import { FacebookMark } from "@/components/FacebookMark";
import { FeedbackAdmin } from "@/components/admin/FeedbackAdmin";
import type { FeedbackReport } from "@/lib/feedback";
import { siteOrigin } from "@/lib/site";
import { ProductionChecklist } from "@/components/admin/ProductionChecklist";
import type { ProductionView } from "@/lib/production";

export const metadata = { title: "แก้ไขทัวร์นาเมนต์" };

export default async function EditTournament({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string; created?: string }>;
}) {
  await requireAdmin();
  const [t, teams, sp, games, seasons] = await Promise.all([
    apiOrNull<TournamentDetail>(
      `/tournaments/${encodeURIComponent((await params).id)}`,
    ),
    fetchAll<Team>("/teams"),
    searchParams,
    allGames(),
    allSeasons(),
  ]);
  if (!t) notFound();
  const positions = games.find((g) => g.id === t.gameId)?.positions;
  const [feedback, origin, production] = await Promise.all([
    api<FeedbackReport>(`/tournaments/${t.id}/feedback/report`).catch(() => null),
    siteOrigin(),
    // A failing checklist read never takes the organizer page down.
    api<ProductionView>(`/production/tournaments/${t.id}`).catch(() => null),
  ]);
  const specialTeams = t.special ? await api<SpecialTeamsView>(`/tournaments/${t.id}/special-teams`) : null;
  const [bracket, solo] = await Promise.all([
    t.format ? apiOrNull<Bracket>(`/tournaments/${t.id}/bracket`) : null,
    t.entryMode === "SOLO"
      ? apiOrNull<SoloView>(`/tournaments/${t.id}/solo`)
      : null,
  ]);
  // Organizers only: every solo applicant's and substitute's Facebook and phone, shown on their rows.
  const soloIds = solo ? [...new Set([...solo.signups, ...(solo.substitutes ?? [])].map((x) => x.discordId).filter((x): x is string => Boolean(x && /^\d{5,25}$/.test(x))))] : [];
  const soloContacts = soloIds.length
    ? (await api<{ data: Record<string, MemberContact> }>("/members/contacts", { method: "POST", json: { ids: soloIds.slice(0, 500) } }).catch(() => ({ data: {} as Record<string, MemberContact> }))).data
    : {};
  // Organizers put teams together from the season's list (when the event has a season) or the substitutes list.
  const stories = (await api<{ data: Story[] }>(`/tournaments/${t.id}/stories`))
    .data;
  // A failing contacts read never takes the whole organizer page down.
  const contacts = t.teams.length ? ((await apiOrNull<{ data: TeamContacts[] }>(`/tournaments/${t.id}/contacts`))?.data ?? []) : [];
  const contactsLink = contacts.length ? <a className="btn btn-sm btn-facebook admin-contacts-jump" href="#contacts"><FacebookMark /> ช่องทางติดต่อนักกีฬา</a> : null;
  const predictions = await apiOrNull<{ markets: Market[]; openable?: OpenableMarket[] }>(
    `/predict/tournaments/${t.id}`,
  );
  const [reserve, season, { data: ranks }] = await Promise.all([
    // With a season, only the substitutes who signed up for that season.
    api<{ data: ReservePlayer[] }>(
      `/special/reserve/private${qs({ gameId: t.gameId, seasonId: t.seasonId ?? undefined })}`,
    ).then((r) => r.data),
    t.seasonId
      ? apiOrNull<SeasonView>(
          `/special/seasons/${encodeURIComponent(t.seasonId)}`,
        )
      : null,
    api<{ data: GameRank[] }>(`/special/ranks${qs({ gameId: t.gameId })}`),
  ]);
  const takenBy = new Map(
    (bracket?.teams ?? t.teams).flatMap((e) =>
      e.roster.map((p) => [p.playerId, e.name] as const),
    ),
  );
  const signUp = new Map(reserve.map((r) => [r.playerId, r]));
  // A season's event draws from the people of that season: its list plus the substitutes who signed up for it.
  const fromReserve = reserve.map((r) => ({
    id: r.playerId,
    name: r.player.name,
    uid: r.player.uid,
    server: r.player.server,
    mmr: r.player.specialMmr,
  }));
  const fromSeason = (season?.players ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    uid: p.uid ?? null,
    server: p.server ?? null,
    mmr: p.specialMmr,
  }));
  const candidates: Candidate[] = [
    ...fromSeason,
    ...fromReserve.filter((r) => !fromSeason.some((p) => p.id === r.id)),
  ].map((p) => {
    const r = signUp.get(p.id);
    return {
      playerId: p.id,
      name: p.name,
      uid: p.uid,
      server: p.server,
      discordId: r?.discordId ?? null,
      position: r?.position ?? null,
      rank: r?.rank ?? null,
      mmr: p.mmr,
      takenBy: takenBy.get(p.id) ?? null,
    };
  });
  // A drawn SOLO tournament's substitutes come first: they are who an organizer swaps into a team.
  if (solo?.drawn) {
    const subs: Candidate[] = (solo.substitutes ?? []).map((s) => ({
      playerId: s.playerId, name: s.name, uid: s.uid, server: s.server, discordId: s.discordId,
      position: s.position, rank: s.rank, mmr: s.mmr, takenBy: takenBy.get(s.playerId) ?? null,
    }));
    candidates.unshift(...subs.filter((c) => !candidates.some((x) => x.playerId === c.playerId)));
  }
  const canAdd = t.bracketStatus === "NONE" || t.bracketStatus === "DRAFT";
  const started = t.bracketStatus === "LIVE" || t.bracketStatus === "DONE";
  const entries = bracket?.teams ?? t.teams;
  const tabs: AdminTab[] = [
    {
      key: "register",
      label: t.special ? "จัดทีม 2 ฝั่ง" : "ลงทะเบียน / ทีม",
      count: t.teams.length,
      aliases: t.special ? ["pick", "teams", "draw", "solo", "roster"] : ["pick", "teams"],
      content: t.special && specialTeams ? <>
        <SpecialTeamEditor key={t.id} tournamentId={t.id} eventName={t.name} view={specialTeams} candidates={candidates} maxSlots={t.rosterMax} rosterMin={t.rosterMin} positions={positions} />
        {t.teams.length > 2 && <EntryManager tournamentId={t.id} entries={t.teams} teams={teams} />}
      </> : (
        <>
          <div className="row between admin-section-head"><h2>ทีมที่ลงแข่ง ({t.teams.length})</h2>{contactsLink}</div>
          <p className="muted small">
            {t.format
              ? "ทีมสมัครเองผ่าน Discord (/register) หรือผู้จัดเพิ่มที่นี่ก่อนเริ่มแข่ง อันดับสุดท้ายจะลงให้อัตโนมัติเมื่อจบสาย"
              : "ทีมจะถูกเพิ่มอัตโนมัติเมื่อบันทึกผลการแข่ง หรือเพิ่มเองล่วงหน้าได้ที่นี่ ใส่อันดับสุดท้ายเมื่อจบรายการ"}
          </p>
          <EntryManager tournamentId={t.id} entries={t.teams} teams={teams} />
          {canAdd && (
            <>
              <h3 className="mt" id="pick">
                สร้างทีมใหม่: พิมพ์รายชื่อเอง หรือติ๊กจากรายชื่อ
                {season ? ` ${season.name}` : "ตัวสำรอง"}
              </h3>
              <PickTeam
                positions={positions}
                tournamentId={t.id}
                candidates={candidates}
                source={season ? `รายชื่อ ${season.name}` : "รายชื่อตัวสำรอง"}
                rosterMin={t.rosterMin}
                rosterMax={t.rosterMax}
                nextName={`ทีม ${t.teams.length + 1}`}
              />
            </>
          )}
        </>
      ),
    },
    {
      key: "draw",
      label: "สุ่มทีม",
      count: solo ? solo.signups.length : undefined,
      aliases: ["solo"],
      content: solo ? (
        <>
          <h2 id="solo">ลงเดี่ยว / สุ่มทีม</h2>
          <SoloAdmin tournamentId={t.id} view={solo} contacts={soloContacts} started={started || t.status === "COMPLETED"} finished={t.bracketStatus === "DONE" || t.status === "COMPLETED"} />
        </>
      ) : (
        <>
          <h2>สุ่มรายชื่อ{season ? ` ${season.name}` : "ตัวสำรอง"}</h2>
          <p className="muted small">
            สุ่มเฉพาะคนที่ยังไม่มีทีมในรายการนี้ สุ่มได้แล้วไปที่ "ลงทะเบียน /
            ทีม" ติ๊กชื่อที่สุ่มได้เพื่อสร้างทีม
          </p>
          <ReserveDraw
            positions={positions}
            ranks={ranks}
            people={candidates
              .filter((c) => !c.takenBy)
              .map((c) => ({
                id: c.playerId,
                name: c.name,
                uid: c.uid,
                rank: c.rank,
                position: c.position,
              }))}
          />
        </>
      ),
    },
    ...(t.format && bracket
      ? [
          {
            key: "roster",
            label: "รายชื่อทีม",
            count: bracket.teams.length,
            content: (
              <>
                <div className="row between admin-section-head"><h2>รายชื่อผู้เล่น</h2>{contactsLink}</div>
                <RosterManager
                  positions={positions}
                  tournamentId={t.id}
                  entries={bracket.teams}
                  rosterMin={t.rosterMin}
                  rosterMax={t.rosterMax}
                  locked={bracket.rosterLocked}
                  lockAt={bracket.rosterLockAt}
                  candidates={candidates}
                />
              </>
            ),
          },
        ]
      : []),
    ...(contacts.length ? [{
      key: "contacts",
      label: "ช่องทางติดต่อ",
      count: contacts.reduce((n, c) => n + c.members.length, 0),
      aliases: ["contact", "facebook"],
      content: <ContactList teams={contacts} />,
    }] : []),
    ...(t.format
      ? [
          {
            key: "bracket",
            label: "สายการแข่งขัน",
            content: (
              <>
                <h2 id="bracket">สายการแข่งขัน</h2>
                <BracketAdmin
                  tournamentId={t.id}
                  format={t.format}
                  bracket={bracket}
                  entries={entries}
                />
              </>
            ),
          },
        ]
      : []),
    {
      key: "predict",
      label: "ทายผล",
      content: (
        <>
          <h2 id="predict"> ทายผล</h2>
          <PredictControls
            tournamentId={t.id}
            specialPair={Boolean(t.special && !t.format)}
            markets={predictions?.markets ?? []}
            openable={predictions?.openable ?? []}
            teams={entries.map((e) => ({ id: e.id, name: e.name }))}
          />
        </>
      ),
    },
    {
      key: "story",
      label: "ต้นเรื่อง",
      count: stories.length,
      content: (
        <>
          <h2 id="story">ต้นเรื่อง ({stories.length})</h2>
          <StoryEditor owner={{ tournamentId: t.id }} stories={stories} />
        </>
      ),
    },
    ...(feedback
      ? [{
          key: "feedback",
          label: "ฟีดแบ็ก",
          count: feedback.summary.total,
          content: (
            <>
              <h2 id="feedback">ฟีดแบ็กจากนักกีฬาและคนดู ({feedback.summary.total})</h2>
              <FeedbackAdmin tournamentId={t.id} report={feedback} publicUrl={`${origin}/tournaments/${t.id}/feedback`} />
            </>
          ),
        }]
      : []),
    ...(production
      ? [{
          key: "production",
          label: production.created ? `เช็กลิสต์งาน ${production.summary.done}/${production.summary.total}` : "เช็กลิสต์งาน",
          content: (
            <>
              <h2 id="production">เช็กลิสต์งานผลิต: โพสต์ · อาร์ตเวิร์ก · ซีน {production.created ? `(${production.summary.done}/${production.summary.total})` : ""}</h2>
              <ProductionChecklist view={production} />
            </>
          ),
        }]
      : []),
    {
      key: "results",
      label: "ผลการแข่งขัน",
      count: t.matches.length,
      content: (
        <>
          <h2>ผลการแข่งขัน</h2>
          {t.matches.length === 0 ? <p className="muted">ยังไม่มีผลการแข่งขัน</p> : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>คู่แข่งขัน</th><th>ผล</th><th>จัดการ</th></tr></thead>
                <tbody>{t.matches.map((m) => (
                  <tr key={m.id}>
                    <td>{m.teamA.name} / {m.teamB.name}</td>
                    <td>{m.scoreA} : {m.scoreB}</td>
                    <td><Link className="btn btn-sm" href={`/admin/matches/${m.id}`}>แก้ผลและสถิติ</Link></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </>
      ),
    },
    {
      key: "settings",
      label: "รายละเอียดและตั้งค่า",
      content: (
        <>
          <h2>รายละเอียดและตั้งค่า</h2>
          <TournamentForm
            key={t.gameId ?? ""}
            tournament={t}
            registrationLocked={t.entryMode === "SOLO" && t.teams.length > 0}
            participantsLocked={t.teams.length > 0 || t.matches.length > 0 || (solo?.signups.length ?? 0) > 0}
            games={games}
            seasons={seasons}
          />
        </>
      ),
    },
  ];
  // Open where the organizer most likely is: the bracket once it runs, otherwise teams / the solo draw.
  const initial =
    t.special && !started ? "register" : started && t.format ? "bracket" : solo && !started ? "draw" : "register";
  return (
    <>
      <div className="page-head">
        <h1>{t.name}</h1>
        <div className="row">
          <Link className="btn btn-sm" href={`/tournaments/${t.id}`}>
            ดูหน้ารายการ
          </Link>
          <Link
            className="btn btn-sm btn-primary"
            href={`/admin/matches/new?tournamentId=${t.id}`}
          >
            + บันทึกผลการแข่งในรายการนี้
          </Link>
          <Link className="btn btn-sm" href={`/admin/tournaments/${t.id}#settings`}>แก้ไขรายละเอียด</Link>
          {contactsLink}
        </div>
      </div>
      {(sp.created === "1" || sp.saved === "1") && (
        <div className="success" role="status" style={{ marginBottom: 16 }}>
          {sp.created === "1" ? "สร้างทัวร์นาเมนต์สำเร็จ" : "บันทึกการแก้ไขสำเร็จ"}
        </div>
      )}
      <TournamentLifecycle
        tournament={t}
        teams={t.teams.length}
        drawn={solo?.drawn ?? false}
        signups={solo?.signups.length ?? 0}
      />
      <AdminTabs initial={initial} tabs={t.special ? tabs.filter((tab) => tab.key !== "draw" && tab.key !== "roster") : tabs} />
      <section className="mt" aria-label="ลบรายการ">
        <h2>ลบรายการ</h2>
        <p className="muted small">รายการและแมตช์จะถูกย้ายไปถังขยะ กู้คืนได้ภายใน 30 วัน เหรียญทายผลจะคืนทันที · <Link href="/admin/trash">เปิดถังขยะ</Link></p>
        <DeleteButton kind="tournaments" id={t.id} label={`ทัวร์นาเมนต์ ${t.name} พร้อมแมตช์ทั้งหมดในรายการ`} />
      </section>
    </>
  );
}
