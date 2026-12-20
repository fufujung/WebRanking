import { redirect } from "next/navigation";
import { api, qs } from "@/lib/api";
import { getMember } from "@/lib/member";
import { allGames } from "@/lib/games";
import { safeNext } from "@/lib/discord";
import type { GameRank, MyCharacter } from "@/lib/types";
import { ProfileRegistration } from "@/components/ProfileRegistration";

export const metadata = { title: "ข้อมูลสมัครแข่งขัน", robots: { index: false } };

export default async function PlayerSetupPage({ searchParams }: { searchParams: Promise<{ next?: string; gameId?: string; playerId?: string }> }) {
  const sp = await searchParams;
  const here = `/me/player${qs({ next: sp.next, gameId: sp.gameId, playerId: sp.playerId })}`;
  const member = await getMember();
  if (!member) redirect(`/login?next=${encodeURIComponent(here)}`);
  const next = safeNext(sp.next) ? sp.next! : "/me";
  const [mine, games] = await Promise.all([api<{ data: MyCharacter[] }>(`/members/${member.id}`), allGames()]);
  const activeGames = games.filter((game) => (game.active !== false || mine.data.some((p) => p.game?.id === game.id)) && (!sp.gameId || game.id === sp.gameId));
  const characters = mine.data.filter((player) => (!sp.gameId || !player.game || player.game.id === sp.gameId) && (!sp.playerId || player.id === sp.playerId));
  const ranksByGame = Object.fromEntries(await Promise.all(activeGames.map(async (game) => [
    game.id,
    (await api<{ data: GameRank[] }>(`/members/${member.id}/player-ranks${qs({ gameId: game.id })}`)).data,
  ])));
  return <ProfileRegistration games={activeGames} characters={characters} registeredGameIds={mine.data.flatMap((player) => player.game ? [player.game.id] : [])} ranksByGame={ranksByGame} initialGameId={sp.gameId} next={next} />;
}
