import type { GamePosition, SoloPosition } from "./types";

export const POSITIONS: SoloPosition[] = ["GUARD", "FORWARD", "CENTER", "ALL"];

export const positionLabel: Record<SoloPosition, string> = {
  GUARD: "Guard (การ์ด บอลหลัก)",
  FORWARD: "Forward (ฟอร์เวิร์ด บอลรอง)",
  CENTER: "Center (เซ็นเตอร์)",
  ALL: "All Around (ได้ทุกตำแหน่ง)",
};

export const positionShort: Record<SoloPosition, string> = { GUARD: "G", FORWARD: "F", CENTER: "C", ALL: "ALL" };
export const defaultPositions: GamePosition[] = POSITIONS.map((id) => ({ id, label: positionLabel[id], flexible: id === "ALL" }));
export function gamePositionText(role: string | null | undefined, positions?: GamePosition[]) {
  if (positions?.length === 0) return null;
  if (positions && role && !positions.some((p) => p.id === role)) return "ตำแหน่งเดิม (ไม่เปิดใช้แล้ว)";
  return positions?.find((p) => p.id === role)?.label ?? positionText(role);
}

/** A player's position as shown on the site: "Center (เซ็นเตอร์)"; anything older that isn't one of the four is shown as typed. */
export function positionText(role: string | null | undefined): string | null {
  if (!role) return null;
  return (POSITIONS as string[]).includes(role) ? positionLabel[role as SoloPosition] : role;
}
