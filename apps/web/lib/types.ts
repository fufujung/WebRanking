export type Status = "UPCOMING" | "ONGOING" | "COMPLETED";

export interface Page<T> {
  data: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface TeamSummary {
  id: string;
  name: string;
  tag: string | null;
  logoUrl: string | null;
  rating: number;
}

export interface Team extends TeamSummary {
  country: string | null;
  gameId?: string | null;
  captainId?: string | null;
  playerCount?: number;
}

export interface TeamStats {
  matches: number;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  pointsFor: number;
  pointsAgainst: number;
  titles?: number;
  tournaments?: number;
  podiums?: number;
}

export interface PlayerStats {
  /** Series played. */
  matches: number;
  games: number;
  wins: number;
  losses: number;
  winRate: number;
  pts: number;
  reb: number;
  blk: number;
  stl: number;
  ast: number;
  lbr: number;
  ppg: number;
  rpg: number;
  apg: number;
  avgRating: number;
  mvp: number;
  svp: number;
}

export type Award = "MVP" | "SVP";

/** The six numbers on the in-game scoreboard. */
export const STAT_KEYS = ["pts", "reb", "blk", "stl", "ast", "lbr"] as const;
export type StatKey = (typeof STAT_KEYS)[number];

export interface Player {
  id: string;
  gameId?: string | null;
  name: string;
  nickname: string | null;
  country: string | null;
  role: string | null;
  inGameRank?: string | null;
  avatarUrl: string | null;
  teamId: string | null;
  /** In-game UID: the same player whatever name they use. */
  uid?: string | null;
  server?: string | null;
  /** Discord account that logged in on the website as this player. */
  discordId?: string | null;
  mmr?: number;
  peakMmr?: number;
  team?: TeamSummary | null;
}

/** An MMR tier, e.g. Gold: 975 up to (not including) next. */
export interface Tier {
  key: string;
  name: string;
  nameTh: string;
  color: string;
  min: number;
  next: number | null;
}

export type SeriesResult = "W" | "L" | "D";

/** Tier, recent form and rank movement for a player or team on a ladder. */
export interface Movement {
  tier: Tier;
  /** 0-100 % of the way to the next tier. */
  tierProgress: number;
  toNextTier: number;
  /** Last five series, newest first. */
  form: SeriesResult[];
  lastDelta: number | null;
  /** Places gained (+) or lost (-) this week; null = new on the ladder. */
  rankChange: number | null;
}

export interface LadderPlayer extends Player, Movement {
  rank: number;
  /** On the blacklist right now. */
  blacklisted?: boolean;
  mmr: number;
  peakMmr: number;
  /** Series played, won and lost. */
  series: number;
  wins: number;
  losses: number;
}

export interface MmrLadder extends Page<LadderPlayer> {
  placing: (Player & { mmr: number; series: number; seriesToPlace: number; tier: Tier })[];
  tiers: (Tier & { players: number })[];
  rules: { start: number; k: number; placementK: number; placementSeries: number; mvpBonus: number; svpBonus: number; movementDays: number };
}

export interface Tournament {
  id: string;
  name: string;
  /** Cover picture / poster (any shape; the web fits it whole into a square frame) (/uploads/... or an http(s) URL). */
  coverUrl?: string | null;
  game: string | null;
  gameId?: string | null;
  /** TEAM: teams sign up. SOLO: players sign up alone and are drawn into teams. */
  entryMode?: "TEAM" | "SOLO";
  teamSize?: number;
  /** A special "เล่นเก่งปากเก่ง" event: results move only the separate special MMR and stats. */
  special?: boolean;
  /** The season of a special event: only players on its list may play. */
  seasonId?: string | null;
  season?: { id: string; name: string } | null;
  location: string | null;
  description: string | null;
  status: Status;
  startDate: string;
  endDate: string | null;
  teamCount?: number;
  matchCount?: number;
  format: Format | null;
  bestOf: number;
  finalBestOf: number | null;
  lateMinutes: number;
  rosterMin: number;
  rosterMax: number;
  maxTeams: number | null;
  registrationOpen: boolean;
  thirdPlaceMatch: boolean;
  grandFinalReset: boolean;
  bracketStatus: BracketStatus;
}

export type Format = "SINGLE_ELIMINATION" | "DOUBLE_ELIMINATION" | "ROUND_ROBIN";
export type BracketStatus = "NONE" | "DRAFT" | "LIVE" | "DONE";

/** A team in a tournament, with the players it registered. */
export interface Entry extends TeamSummary {
  seed: number | null;
  placement: number | null;
  captainDiscordId: string | null;
  /** Other Discord accounts of the team, let into match rooms. */
  memberDiscordIds?: string[];
  registeredAt: string;
  roster: { playerId: string; name: string; discordId: string | null; uid?: string | null; server?: string | null }[];
}

export interface BracketSlot {
  id: string;
  code: string;
  number: number;
  stage: "W" | "L" | "GF" | "P3" | "RR";
  round: number;
  position: number;
  label: string;
  bestOf: number;
  teamA: Entry | null;
  teamB: Entry | null;
  byeA: boolean;
  byeB: boolean;
  sourceA: string | null;
  sourceB: string | null;
  status: "PENDING" | "READY" | "DONE" | "SKIPPED";
  outcome: "PLAYED" | "WALKOVER" | "BYE" | null;
  winnerId: string | null;
  loserId: string | null;
  scoreA: number | null;
  scoreB: number | null;
  matchId: string | null;
  scheduledAt: string | null;
  deadline: string | null;
  checkInA: string | null;
  checkInB: string | null;
  disputed: boolean;
  disputeNote: string | null;
  winnerTo: string | null;
  loserTo: string | null;
  completedAt: string | null;
}

export interface Bracket {
  tournamentId: string;
  name: string;
  format: Format | null;
  status: BracketStatus;
  bestOf: number;
  finalBestOf: number | null;
  lateMinutes: number;
  rosterMin: number;
  rosterMax: number;
  maxTeams: number | null;
  registrationOpen: boolean;
  startDate: string;
  rosterLocked: boolean;
  rosterLockAt: string | null;
  teams: Entry[];
  positions: (string | null)[] | null;
  matches: BracketSlot[];
  standings: { position: number; teamId: string; played: number; wins: number; draws: number; losses: number; gamesFor: number; gamesAgainst: number; diff: number; points: number; team: Entry | null }[] | null;
  placements: { placement: number; team: Entry }[];
}

export interface Match {
  id: string;
  tournamentId: string;
  round: string | null;
  teamAId: string;
  teamBId: string;
  scoreA: number;
  scoreB: number;
  winnerId: string | null;
  ratingDeltaA: number;
  ratingDeltaB: number;
  imageUrl: string | null;
  notes: string | null;
  /** Where the result came from, e.g. "discord"; null when typed in on the website. */
  source?: string | null;
  playedAt: string;
  teamA: TeamSummary;
  teamB: TeamSummary;
  tournament: { id: string; name: string; special?: boolean };
}

export interface StatLine extends Record<StatKey, number> {
  id: string;
  playerId: string;
  teamId: string;
  rating: number | null;
  award: Award | null;
  player: Pick<Player, "id" | "name" | "nickname" | "avatarUrl" | "teamId">;
}

export interface MatchGame {
  id: string;
  number: number;
  scoreA: number;
  scoreB: number;
  imageUrl: string | null;
  playerStats: StatLine[];
}

export interface SeriesTotals extends Record<StatKey, number> {
  player: StatLine["player"];
  teamId: string;
  games: number;
  mvp: number;
  svp: number;
  avgRating: number | null;
}

export interface MatchDetail extends Match {
  /** The bracket match this series decides, if any. */
  bracketSlot: { id: string; code: string; number: number } | null;
  sourceRef: string | null;
  games: MatchGame[];
  players: SeriesTotals[];
  /** Pictures copied from the Discord room before it was deleted. */
  pictures?: { url: string }[];
}

export interface TeamDetail extends Team, Movement {
  rank: number;
  game?: { id: string; name: string } | null;
  stats: TeamStats;
  players: (Player & { mmr: number; tier: Tier; stats: PlayerStats })[];
  tournaments: { placement: number | null; tournament: Tournament }[];
  recentMatches: Match[];
}

export interface BlacklistEntry {
  id: string;
  playerId: string;
  tournamentId: string | null;
  slotCode: string | null;
  matchNumber: number | null;
  teamName: string | null;
  source: "AUTO" | "ADMIN";
  reason: string;
  penalty: number;
  createdAt: string;
  liftedAt: string | null;
  liftNote: string | null;
  player: { id: string; name: string; nickname: string | null; avatarUrl: string | null; uid: string | null; server: string | null; discordId: string | null; mmr: number };
  tournament: { id: string; name: string } | null;
}

export interface PlayerBlacklist {
  active: boolean;
  penalty: number;
  entries: BlacklistEntry[];
}

export interface PlayerDetail extends Player {
  blacklist?: PlayerBlacklist;
  guild?: GuildSummary | null;
  mmr: number;
  peakMmr: number;
  tier: Tier;
  tierProgress: number;
  toNextTier: number;
  series: number;
  placed: boolean;
  seriesToPlace: number;
  /** The game this character plays; the rank below is within it. */
  game?: { id: string; name: string } | null;
  gameId?: string | null;
  /** Place on the MMR ladder; null while placing. */
  mmrRank: number | null;
  rankedPlayers: number;
  rankChange: number | null;
  /** Names used before, newest first. */
  names: { name: string; firstSeen: string; lastSeen: string }[];
  /** Oldest first, one point per series. */
  mmrHistory: { match: Match; before: number; delta: number; after: number; result: SeriesResult }[];
  stats: PlayerStats;
  /** The separate "เล่นเก่งปากเก่ง" record; null when the player never played a special event. */
  special?: SpecialSummary | null;
  recentGames: ({ match: Match; game: { number: number; scoreA: number; scoreB: number }; team: TeamSummary; rating: number | null; award: Award | null } & Record<StatKey, number>)[];
}

export interface Standing extends TeamStats {
  position: number;
  teamId: string;
  points: number;
  diff: number;
  placement: number | null;
  team: TeamSummary | null;
}

export interface TournamentDetail extends Tournament {
  /** The feedback form is taking answers (the event is over and the organizer has not closed it). */
  feedbackOpen?: boolean;
  feedbackClosed?: boolean;
  teams: Entry[];
  standings: Standing[];
  matches: Match[];
}

export interface Overview {
  totals: { teams: number; players: number; tournaments: number; matches: number; ongoingTournaments: number };
  topTeams: Team[];
  topPlayers: LadderPlayer[];
  recentMatches: Match[];
  upcomingTournaments: Tournament[];
  normalTournaments: Tournament[];
  specialTournaments: Tournament[];
}

export interface ApiKeyInfo {
  id: string;
  name: string;
  prefix: string;
  scope: "read" | "admin" | "draft";
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** GET /stats/admin: everything the admin dashboard shows. */
export interface AdminDashboard {
  totals: { teams: number; players: number; tournaments: number; matches: number; ongoingTournaments: number; rankedPlayers: number; placingPlayers: number };
  week: { matches: number; prevMatches: number | null; newPlayers: number; newTeams: number; matchesToday: number };
  days: { date: string; matches: number; games: number; newPlayers: number; newTeams: number }[];
  tiers: (Tier & { players: number })[];
  topPlayers: LadderPlayer[];
  todo: {
    playersWithoutUid: number;
    linkRequests: number;
    teamsWithoutLogo: number;
    playersWithoutTeam: number;
    readyMatches: { tournamentId: string; name: string; count: number }[];
    disputes: { id: string; number: number; tournamentId: string; name: string }[];
    openRegistration: { id: string; name: string; teams: number; maxTeams: number | null }[];
  };
}

export type AdPlacement = "banner" | "card" | "popup";

export interface Ad {
  id: string;
  title: string;
  placement: AdPlacement;
  imageUrl: string;
  mobileImageUrl: string | null;
  linkUrl: string;
  active: boolean;
  startsAt: string | null;
  endsAt: string | null;
  clicks: number;
  createdAt: string;
}

export interface GameRank {
  name: string;
  iconUrl: string | null;
}
export interface ConfiguredRank extends GameRank { id: string; archived: boolean; aliases: string[] }
export interface GamePosition { id: string; label: string; flexible: boolean }

export interface Game {
  id: string;
  name: string;
  /** In-game ranks, lowest first. */
  ranks?: GameRank[];
  rankSettings?: ConfiguredRank[];
  positions?: GamePosition[];
  logoUrl?: string | null;
  active?: boolean;
  showTeams?: boolean;
  showGuilds?: boolean;
  showReserve?: boolean;
  allowSolo?: boolean;
  players?: number;
  teams?: number;
  tournaments?: number;
}

export interface TeamMember {
  id: string;
  name: string;
  nickname: string | null;
  avatarUrl: string | null;
  mmr: number;
  linked: boolean;
  captain: boolean;
}

/** One of the logged-in player's characters, with its game, rank in that game and team. */
export interface MyCharacter extends Omit<Player, "team"> {
  mmr: number;
  tier: Tier;
  game: { id: string; name: string } | null;
  rank: number | null;
  rankedPlayers: number;
  series: number;
  seriesToPlace: number;
  team: {
    id: string;
    name: string;
    tag: string | null;
    logoUrl: string | null;
    rating: number;
    captainId: string | null;
    isCaptain: boolean;
    inviteCode: string | null;
    members: TeamMember[];
  } | null;
  guild: MyGuild | null;
  guildInvites: GuildInviteReceived[];
}

export interface GuildSummary {
  id: string;
  name: string;
  tag: string | null;
  logoUrl: string | null;
}

/** A member as the guild shows them: guildRank is their place inside the guild by MMR (null until they play). */
export interface GuildMember {
  id: string;
  name: string;
  nickname: string | null;
  avatarUrl: string | null;
  role: string | null;
  mmr: number;
  tier: Tier;
  series: number;
  linked: boolean;
  leader: boolean;
  guildRank: number | null;
}

export interface Guild extends GuildSummary {
  description: string | null;
  gameId: string | null;
  game: { id: string; name: string } | null;
  leaderId: string | null;
  capacity: number;
  memberCount: number;
  createdAt: string;
}

/** Guilds rank by score: the average MMR of their best 5 members who have played (null until someone plays). */
export interface GuildStanding {
  score: number | null;
  rank: number | null;
}

export interface GuildListItem extends Guild, GuildStanding {
  leader: Pick<GuildMember, "id" | "name" | "nickname" | "avatarUrl" | "mmr" | "tier"> | null;
  top: Pick<GuildMember, "id" | "name" | "nickname" | "avatarUrl" | "mmr" | "tier"> | null;
}

export interface GuildDetail extends Guild, GuildStanding {
  /** How many guilds the rank is out of. */
  guilds: number;
  full: boolean;
  leader: (GuildMember & { team: TeamSummary | null; mmrRank: number | null }) | null;
  top: (GuildMember & { team: TeamSummary | null; mmrRank: number | null }) | null;
  members: (GuildMember & { team: Omit<TeamSummary, "rating"> | null; mmrRank: number | null })[];
}

export interface MyGuild extends GuildSummary {
  description: string | null;
  capacity: number;
  leaderId: string | null;
  memberCount: number;
  isLeader: boolean;
  myRank: number | null;
  members: GuildMember[];
  invites: { id: string; createdAt: string; player: { id: string; name: string; uid: string | null; server: string | null; linked: boolean; inGuild: boolean } }[];
}

export interface GuildInviteReceived {
  id: string;
  createdAt: string;
  guild: GuildSummary & { capacity: number; memberCount: number };
}

export interface InviteInfo {
  id: string;
  name: string;
  tag: string | null;
  logoUrl: string | null;
  rating: number;
  game: { id: string; name: string } | null;
  memberCount: number;
  full: boolean;
}

export type SoloPosition = string;

export interface SoloSignup {
  playerId: string;
  name: string;
  nickname: string | null;
  avatarUrl: string | null;
  uid: string | null;
  server: string | null;
  mmr: number;
  discordId: string | null;
  position: SoloPosition;
  rank: string;
  /** The rank screenshot given with the sign-up (organizers check it); null for old or organizer-typed sign-ups. */
  rankProofUrl?: string | null;
  signedUpAt: string;
  /** Plays on a drawn team of this tournament. */
  onTeam?: boolean;
}

export interface SoloView {
  entryMode: "TEAM" | "SOLO";
  teamSize: number;
  maxTeams: number | null;
  ranks: GameRank[];
  positions?: GamePosition[];
  registrationOpen: boolean;
  drawn: boolean;
  /** Teams are drawn and the organizer takes substitutes: players not on a team can still sign up. */
  substitutesOpen?: boolean;
  signups: SoloSignup[];
  /** After the draw: everyone signed up who is not on a team. */
  substitutes?: SoloSignup[];
}

export interface SoloDraw {
  revision: string;
  teams: { players: SoloSignup[]; rankTotal: number; mmrAverage: number; positionsOk: boolean }[];
  reserves: SoloSignup[];
}

/** A player's record in the special "เล่นเก่งปากเก่ง" events, kept apart from the main ranking. */
export interface SpecialSummary {
  mmr: number;
  peakMmr: number;
  tier: Tier;
  tierProgress: number;
  toNextTier: number;
  series: number;
  placed: boolean;
  rank: number | null;
  rankedPlayers: number;
  stats: PlayerStats;
}

/** One person on the always-open substitutes list. Facebook, phone and Discord only come with the admin list. */
export interface ReservePlayer {
  id: string;
  playerId: string;
  position: SoloPosition | null;
  rank: string | null;
  createdAt: string;
  updatedAt: string;
  player: { id: string; name: string; nickname: string | null; avatarUrl: string | null; uid: string | null; server: string | null; role: string | null; specialMmr: number; team: TeamSummary | null };
  facebook?: string | null;
  phone?: string | null;
  discordId?: string | null;
  /** The seasons this substitute signed up for, newest first. */
  seasons?: { id: string; name: string }[];
}

/** A season of the special events: the players allowed to play in its events. The special MMR carries on across seasons. */
export interface SpecialSeason {
  id: string;
  name: string;
  gameId: string | null;
  startDate: string;
  endDate: string | null;
  /** How many players and events (in a list). */
  players?: number;
  events?: number;
  /** Substitutes can sign up for this season. */
  reserveOpen?: boolean;
  /** How many substitutes signed up (in a list). */
  reserves?: number;
}

export interface SeasonView extends Omit<SpecialSeason, "players" | "events"> {
  game: { id: string; name: string } | null;
  players: (Player & { specialMmr: number; addedAt: string })[];
  tournaments: { id: string; name: string; status: Status; startDate: string; matches: number }[];
}

export interface SeasonAddResult {
  added: { id: string; name: string; uid: string | null; created: boolean }[];
  already: number;
  problems: { line: number; text: string; reason: string }[];
}

export interface SpecialBoard {
  /** The season shown (null = every special event). */
  season: (SpecialSeason & { players: number }) | null;
  seasons: SpecialSeason[];
  /** The latest season that has started. */
  currentSeasonId: string | null;
  /** The ranks substitutes pick from: the game's in-game ranks, lowest first. */
  ranks: GameRank[];
  ranked: LadderPlayer[];
  placing: MmrLadder["placing"];
  tiers: MmrLadder["tiers"];
  stats: (Player & { rank: number; mmr: number; tier: Tier; stats: PlayerStats })[];
  events: (Tournament & { matches: number })[];
  reserve: ReservePlayer[];
  /** Seasons taking substitutes now, newest first. */
  reserveSeasons?: { id: string; name: string; gameId: string | null }[];
  rules: MmrLadder["rules"];
}

// ---------- Predictions (free coins) ----------

export interface PredictRules {
  welcome: number;
  daily: number;
  streakStep: number;
  streakMax: number;
  watch: number;
  watchEveryMinutes: number;
  watchPerDay: number;
}

export interface PredictTournament {
  id: string;
  name: string;
  bracketStatus: "NONE" | "DRAFT" | "LIVE" | "DONE";
  special: boolean;
  startDate: string;
  season: { id: string; name: string } | null;
  teams: number;
  open: number;
  markets: number;
  picks: number;
}

export interface MarketOption {
  team: { id: string; name: string; tag: string | null; logoUrl: string | null };
  coins: number;
  people: number;
  percent: number;
}

export interface Market {
  id: string;
  /** CUSTOM: a pair the organizer set up by hand ("ทีม A vs ทีม B"). */
  kind: "MATCH" | "GAME" | "CHAMPION" | "CUSTOM";
  key: string;
  /** What to call it: "ใครจะเป็นแชมป์", "คู่ที่ 3", or a hand-made pair's name. */
  title: string;
  label: string | null;
  /** A hand-made pair played over rounds (BO3/BO5): its rounds are GAME markets whose match is this key. */
  bestOf?: number | null;
  /** Per-game markets: the game in the series (1..BO) and the match key they belong to. */
  game: number | null;
  match: string | null;
  number: number | null;
  stage: string | null;
  round: number | null;
  status: "OPEN" | "CLOSED" | "SETTLED" | "REFUNDED";
  open: boolean;
  locksAt: string | null;
  winnerTeamId: string | null;
  score: { a: number | null; b: number | null } | null;
  pool: number;
  people: number;
  options: MarketOption[];
  mine: { teamId: string; amount: number; payout: number | null } | null;
  topWinners: { discordId: string; name: string; avatarUrl: string | null; won: number }[];
}

/** A bracket match (or the champion pick) an organizer can still open for predictions. */
export interface OpenableMarket {
  /** The bracket match's code, or "CHAMPION". */
  code: string;
  title: string;
  number: number | null;
  scheduledAt: string | null;
  teams: { id: string; name: string; tag: string | null; logoUrl: string | null }[];
}

export interface PredictLeader {
  rank: number;
  discordId: string;
  name: string;
  avatarUrl: string | null;
  coins: number;
  net: number | null;
  correct: number | null;
  picks: number | null;
}

export interface Wallet {
  discordId: string;
  name: string | null;
  coins: number;
  joined: boolean;
  streak: number;
  dailyClaimed: boolean;
  nextDaily: number;
  welcome: number;
  watchedToday: number;
  rules: PredictRules;
  bets: { id: string; teamId: string; teamName: string; amount: number; payout: number | null; createdAt: string; market: { id: string; kind: Market["kind"]; key: string; label: string; status: Market["status"]; winnerTeamId: string | null; tournament: { id: string; name: string } } }[];
}

/** A story post (ต้นเรื่อง) of an event: a Facebook link with an optional title. */
export interface Story {
  id: string;
  title: string | null;
  url: string;
  position: number;
}

/** A Discord account asking to be linked to a character that already exists; an organizer approves it. */
export interface LinkRequest {
  id: string;
  playerId: string;
  discordId: string;
  name: string | null;
  createdAt: string;
  player: { id: string; name: string; nickname: string | null; uid: string | null; server: string | null; discordId: string | null; avatarUrl: string | null; team: { id: string; name: string } | null };
}

/** A deleted tournament kept for 30 days. */
export interface TrashItem {
  id: string;
  kind: "TOURNAMENT";
  refId: string;
  name: string;
  summary: string | null;
  deletedAt: string;
  expiresAt: string;
}

/** A link this account asked for that still waits for an organizer. */
export interface PendingLink {
  id: string;
  createdAt: string;
  player: { id: string; name: string; uid: string | null };
}

/** One slot of a pick/ban draft: side A is blue, B is red. */
export interface DraftSlot {
  side: "A" | "B";
  kind: "ban" | "pick";
  char: string;
  name: string | null;
  /** The character this form belongs to, e.g. "Akashi" for "Akashi SP". */
  group?: string | null;
}

/** The pick/ban draft of one game, sent live by the broadcast bot. */
export interface Draft {
  id: string;
  ref: string;
  teamA: string;
  teamB: string;
  teamAId: string | null;
  teamBId: string | null;
  gameNo: number;
  slots: DraftSlot[];
  winner: "A" | "B" | null;
  /** bot = sent live during the stream; picture = read afterwards from the result pictures. */
  source?: "bot" | "picture";
  playedAt: string;
  updatedAt: string;
}

export interface DraftCharStat {
  char: string;
  name: string;
  picks: number;
  bans: number;
  wins: number;
  losses: number;
  pickRate: number;
  banRate: number;
  presence: number;
  winRate: number | null;
}

export interface TournamentDrafts {
  data: Draft[];
  games: number;
  decided: number;
  /** Games in all recorded results of the tournament, with a draft or not. */
  gamesPlayed: number;
  /** Per form (each form of a character on its own). */
  characters: DraftCharStat[];
  /** Per character, its forms merged. */
  groups: DraftCharStat[];
}

/** A website alert about the member's own matches (กระดิ่งแจ้งเตือน). */
export type MatchAlertKind = "MATCH_TIME" | "MATCH_REMINDER" | "TEAM_DRAWN" | "RESERVE" | "ROOM_READY" | "FACEBOOK_ASK" | "FACEBOOK_ADDED";
export interface MatchAlert {
  id: string;
  kind: MatchAlertKind;
  tournamentId: string | null;
  matchId: string | null;
  title: string;
  body: string;
  /** A website path, or the match room in Discord. */
  link: string | null;
  createdAt: string;
  readAt: string | null;
}
export interface MatchAlerts {
  unread: number;
  data: MatchAlert[];
}

export interface MyCompetition {
  id: string;
  name: string;
  gameId: string | null;
  status: string;
  entryMode: string;
  teamName: string | null;
  /** This member leads the team (SOLO: the drawn team's captain). */
  isCaptain?: boolean;
  /** The captain may still name the drawn team (until the first match starts). */
  canNameTeam?: boolean;
  placement: number | null;
  assignment: "WAITING" | "ASSIGNED" | "RESERVE" | null;
  roster: {
    id: string;
    name: string;
    nickname: string | null;
    avatarUrl: string | null;
    role: string | null;
    inGameRank: string | null;
    discordId: string | null;
    isMe: boolean;
    /** The teammate's Facebook (a link, or a plain name from an old substitute sign-up); null when none or hidden. */
    facebook: string | null;
    /** The same as a safe https Facebook link, or null when it is only a name. */
    facebookUrl: string | null;
  }[];
}

/** The logged-in member's own Facebook, shown to their tournament teammates unless hidden. */
export interface MemberContact {
  facebook: string | null;
  facebookUrl: string | null;
  hideFacebook: boolean;
  source: "own" | "reserve" | null;
  /** Only the member and organizers see it. */
  phone: string | null;
  /** An own Facebook link or a phone is saved (what the site asks for when it is required). */
  reachable: boolean;
}

/** Organizers: one tournament team with each player's Facebook (hidden ones too, marked). */
export interface TeamContacts {
  team: { id: string; name: string };
  members: { playerId: string; name: string; discordId: string | null; facebook: string | null; facebookUrl: string | null; hideFacebook: boolean; phone: string | null }[];
}

/** GET /tournaments/:id/leaders: each player's totals over the tournament and the top of each stat. */
export type LeaderStat = "pts" | "reb" | "ast" | "blk" | "stl";
export interface LeaderPlayer { id: string; name: string; nickname: string | null; avatarUrl: string | null }
export interface LeaderTeam { id: string; name: string; tag: string | null; logoUrl: string | null }
export interface TournamentLeaders {
  tournamentId: string;
  players: { player: LeaderPlayer; team: LeaderTeam | null; games: number; pts: number; reb: number; blk: number; stl: number; ast: number; lbr: number; avgRating: number | null; mvp: number; svp: number }[];
  leaders: Record<LeaderStat, { place: number; value: number; perGame: number; player: LeaderPlayer; team: LeaderTeam | null; games: number }[]>;
}

/** A helper (ผู้ช่วย) login for the back office. */
export type StaffAccountInfo = {
  id: string;
  username: string;
  name: string;
  active: boolean;
  discordId: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  /** How many changes (and logins) are in their log. */
  actions: number;
};

/** One write (or login) a helper made. */
export type StaffLogEntry = {
  id: string;
  staffId: string;
  staffName: string;
  staffUsername: string;
  method: string;
  path: string;
  status: number;
  createdAt: string;
};
