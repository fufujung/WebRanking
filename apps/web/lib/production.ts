/** The organizer's production checklist (posts, artworks, scenes per tournament stage): types and Thai labels. */
export type ProductionStage = "PREP" | "SIGNUP" | "BRACKET" | "MATCHDAY" | "RESULTS";
export type ProductionKind = "POST" | "ARTWORK" | "SCENE" | "OTHER";

export const stages: { key: ProductionStage; label: string; hint: string }[] = [
  { key: "PREP", label: "เตรียมงาน", hint: "ก่อนประกาศทัวร์" },
  { key: "SIGNUP", label: "เปิดรับสมัคร", hint: "ช่วงรับสมัครทีม / ผู้เล่น" },
  { key: "BRACKET", label: "ประกาศสาย", hint: "หลังปิดรับสมัคร จัดสายแล้ว" },
  { key: "MATCHDAY", label: "วันแข่ง · ไลฟ์", hint: "ฉากใน vMix และโพสต์วันแข่ง" },
  { key: "RESULTS", label: "สรุปผล", hint: "หลังจบทัวร์" },
];
export const stageLabel = Object.fromEntries(stages.map((s) => [s.key, s.label])) as Record<ProductionStage, string>;

export const kinds: { key: ProductionKind; label: string; icon: string }[] = [
  { key: "POST", label: "โพสต์", icon: "📣" },
  { key: "ARTWORK", label: "อาร์ตเวิร์ก", icon: "🎨" },
  { key: "SCENE", label: "ซีน", icon: "🎬" },
  { key: "OTHER", label: "อื่นๆ", icon: "📌" },
];
export const kindLabel = Object.fromEntries(kinds.map((k) => [k.key, `${k.icon} ${k.label}`])) as Record<ProductionKind, string>;

export interface ProductionTemplateItem {
  id: string;
  stage: ProductionStage;
  kind: ProductionKind;
  title: string;
  note: string | null;
  sortOrder: number;
}

export interface ProductionItem extends ProductionTemplateItem {
  driveUrl: string | null;
  done: boolean;
  doneAt: string | null;
  doneBy: string | null;
}

export interface ProductionView {
  tournament: { id: string; name: string; status: string; startDate: string };
  created: boolean;
  driveUrl: string | null;
  summary: {
    total: number;
    done: number;
    stages: { stage: ProductionStage; total: number; done: number }[];
    kinds: { kind: ProductionKind; total: number }[];
  };
  items: ProductionItem[];
}

/** Same rule as the API: Google Drive / Docs links only. */
export const isDriveUrl = (v: string) => /^https:\/\/(?:drive|docs)\.google\.com\//i.test(v.trim());
