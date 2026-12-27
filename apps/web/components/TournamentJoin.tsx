import Link from "@/components/LoadingLink";
import { api } from "@/lib/api";
import { getMember } from "@/lib/member";
import { registrationLabel } from "@/lib/tournamentWorkflow";
import type { MemberContact, MyCharacter, SoloView, TournamentDetail } from "@/lib/types";
import { TournamentJoinForm } from "./TournamentJoinForm";

export async function TournamentJoin({
  tournament: t,
}: {
  tournament: TournamentDetail;
}) {
  const member = await getMember();
  const solo = t.entryMode === "SOLO";
  const [mine, view, contact] = await Promise.all([
    member ? api<{ data: MyCharacter[] }>(`/members/${member.id}`) : null,
    solo ? api<SoloView>(`/tournaments/${t.id}/solo`) : null,
    member ? api<{ data: MemberContact }>(`/members/${member.id}/contact`).then((r) => r.data).catch(() => null) : null,
  ]);
  const eligible =
    mine?.data.filter((p) => !t.gameId || !p.game || p.game.id === t.gameId) ??
    [];
  const current = solo
    ? view?.signups.some((s) => Boolean(member && s.discordId === member.id))
    : t.teams.some(
        (e) =>
          e.captainDiscordId === member?.id ||
          e.roster.some((r) => r.discordId === member?.id) ||
          eligible.some((p) => p.team?.id === e.id),
      );
  const state = registrationLabel(t, t.teams.length);
  // Teams are drawn and the organizer takes substitutes again: players not on a team may sign up.
  const substitute = Boolean(solo && view?.drawn && view.substitutesOpen);
  const mySignup = solo && member ? view?.signups.find((s) => s.discordId === member.id) ?? null : null;
  const closed = substitute
    ? null
    : state === "เปิดรับสมัคร"
      ? solo && view && !view.registrationOpen ? "ปิดรับสมัคร" : null
      : state;
  return (
    <div className="tournament-join-action">
      {!member ? (
        <div>
          {closed && closed !== "ปิดรับสมัคร" && <p className="notice">{closed}</p>}
          {closed ? <button type="button" className="btn btn-primary tournament-join-closed" disabled>ปิดรับสมัคร</button> : <Link
            href={`/login?next=${encodeURIComponent(`/tournaments/${t.id}`)}`}
            className="btn btn-primary"
          >
            สมัครเข้าร่วม
          </Link>}
        </div>
      ) : (
        <TournamentJoinForm
          id={t.id}
          solo={solo}
          characters={eligible.map(({ id, name, role, inGameRank, team }) => ({
            id,
            name,
            role,
            inGameRank,
            team,
          }))}
          ranks={view?.ranks.map((r) => r.name) ?? []}
          positions={view?.positions}
          registered={Boolean(current)}
          drawn={Boolean(view?.drawn)}
          substitute={substitute || Boolean(view?.drawn && mySignup && !mySignup.onTeam)}
          canWithdraw={solo && (view?.drawn
            ? Boolean(mySignup && !mySignup.onTeam) && t.status !== "COMPLETED" && t.bracketStatus !== "DONE"
            : t.status !== "COMPLETED" && t.bracketStatus !== "LIVE" && t.bracketStatus !== "DONE")}
          closed={closed}
          rosterMin={t.rosterMin}
          rosterMax={t.rosterMax}
          gameId={t.gameId}
          mySignup={mySignup}
          canEdit={Boolean(solo && ((view?.registrationOpen && !view.drawn) || (substitute && mySignup && !mySignup.onTeam)))}
          facebook={contact?.facebookUrl ?? ""}
          hasPhone={Boolean(contact?.phone)}
        />
      )}
    </div>
  );
}
