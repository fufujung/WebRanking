/** Labels for the feedback form (the API stores only the keys, see apps/api/src/lib/feedback.ts). */

export type FeedbackRole = "PLAYER" | "VIEWER";
export type NextSeason = "YES" | "MAYBE" | "NO";

export const roleLabel: Record<FeedbackRole, string> = { PLAYER: "นักกีฬา (ลงแข่ง)", VIEWER: "คนดู / แฟนบอล" };

export const playerQuestions = [
  { key: "signup", label: "การสมัครและลงทะเบียน", hint: "ง่าย เร็ว ไม่งง" },
  { key: "teamDraw", label: "ความแฟร์ของการสุ่มทีม", hint: "แรงค์และตำแหน่งในทีมสมดุลไหม" },
  { key: "schedule", label: "วันและเวลาแข่ง", hint: "เวลาเหมาะ ไม่ดึกหรือเร็วไป" },
  { key: "rooms", label: "ห้อง Discord และการนัดแข่ง", hint: "หาห้อง หาคู่แข่ง เช็คอินง่ายไหม" },
  { key: "results", label: "การส่งผลและสถิติ", hint: "ส่งรูปผล บอทอ่านแต้มถูกไหม" },
  { key: "rules", label: "กติกาและการตัดสิน", hint: "ชัดเจน ยุติธรรม" },
  { key: "staff", label: "การดูแลของทีมงาน", hint: "ตอบไว ช่วยแก้ปัญหา" },
] as const;

export const viewerQuestions = [
  { key: "stream", label: "ภาพและเสียงของไลฟ์", hint: "ชัด ไม่กระตุก" },
  { key: "commentary", label: "การพากย์และบรรยาย", hint: "สนุก เข้าใจเกม" },
  { key: "followWeb", label: "ติดตามตาราง ผล และสถิติบนเว็บ", hint: "หาง่าย อ่านง่าย" },
  { key: "predict", label: "เกมทายผลและปุ่มเชียร์", hint: "สนุก อยากเล่นอีก" },
  { key: "schedule", label: "วันและเวลาแข่ง", hint: "สะดวกดู" },
] as const;

export const ratingLabel: Record<string, string> = Object.fromEntries([...playerQuestions, ...viewerQuestions].map((q) => [q.key, q.label]));

export const channelOptions = [
  { key: "YOUTUBE", label: "YouTube" },
  { key: "FACEBOOK", label: "Facebook" },
  { key: "TIKTOK", label: "TikTok" },
  { key: "DISCORD", label: "Discord" },
  { key: "WEBSITE", label: "เว็บไซต์ The Ranking" },
] as const;
export const channelLabel: Record<string, string> = Object.fromEntries(channelOptions.map((c) => [c.key, c.label]));

export const nextSeasonOptions: { key: NextSeason; player: string; viewer: string }[] = [
  { key: "YES", player: "มาแน่นอน", viewer: "ดูแน่นอน" },
  { key: "MAYBE", player: "อาจจะ", viewer: "อาจจะ" },
  { key: "NO", player: "ไม่มา", viewer: "ไม่ดู" },
];
export const nextSeasonLabel: Record<NextSeason, string> = { YES: "มา/ดูแน่นอน", MAYBE: "อาจจะ", NO: "ไม่" };

export const starWord = ["", "แย่มาก", "พอใช้", "โอเค", "ดี", "ดีมาก"];

export interface FeedbackStatus {
  tournament: { id: string; name: string; status: string; entryMode: string };
  open: boolean;
  closed: boolean;
  over: boolean;
  responses: number;
}

export interface FeedbackAnswer {
  id: string;
  role: FeedbackRole;
  overall: number;
  nextSeason: NextSeason | null;
  ratings: Record<string, number>;
  channels: string[];
  liked: string | null;
  improve: string | null;
  idea: string | null;
  name: string | null;
  discordName: string | null;
  loggedIn: boolean;
  source: "WEB" | "DISCORD";
  createdAt: string;
  updatedAt: string;
}

type Part = { count: number; overall: number | null; ratings: Record<string, { average: number | null; count: number }> };

export interface FeedbackReport extends FeedbackStatus {
  summary: {
    total: number;
    overall: number | null;
    stars: Record<string, number>;
    player: Part;
    viewer: Part;
    nextSeason: Record<NextSeason, number>;
    channels: Record<string, number>;
  };
  data: FeedbackAnswer[];
}
