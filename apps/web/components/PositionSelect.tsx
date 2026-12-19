import { defaultPositions } from "@/lib/solo";
import type { GamePosition } from "@/lib/types";

/** The four positions to pick from (Guard, Forward, Center, All Around), or none. */
export function PositionSelect({ value, name = "role", positions = defaultPositions }: { value: string | null | undefined; name?: string; positions?: GamePosition[] }) {
  const known = value && positions.some((p) => p.id === value) ? value : "";
  return (
    <label>
      ตำแหน่ง
      <select name={name} defaultValue={known}>
        <option value="">ยังไม่ระบุ</option>
        {positions.map((p) => (
          <option key={p.id} value={p.id}>{p.label}</option>
        ))}
      </select>
    </label>
  );
}
