/** Turns a helper's logged API write into a short Thai line for Bank. */
const AREAS: [RegExp, string][] = [
  [/^\/tournaments\/[^/]+\/bracket/, "สายการแข่ง"],
  [/^\/tournaments\/[^/]+\/(registrations|entries|solo)/, "การสมัครทัวร์"],
  [/^\/tournaments\/[^/]+\/drafts/, "แบน/พิค"],
  [/^\/tournaments/, "ทัวร์นาเมนต์"],
  [/^\/matches/, "ผลการแข่ง"],
  [/^\/teams/, "ทีม"],
  [/^\/players/, "ผู้เล่น"],
  [/^\/guilds/, "กิลด์"],
  [/^\/blacklist/, "Blacklist"],
  [/^\/special/, "เล่นเก่งปากเก่ง"],
  [/^\/predict/, "ทายผล"],
  [/^\/members/, "สมาชิก"],
  [/^\/uploads?/, "อัปโหลดรูป"],
];

const VERBS: Record<string, string> = { POST: "เพิ่ม/สั่ง", PUT: "แก้", PATCH: "แก้", DELETE: "ลบ" };

export function describeStaffAction(method: string, path: string): string {
  if (method === "LOGIN") return "เข้าสู่ระบบ";
  const area = AREAS.find(([re]) => re.test(path))?.[1] ?? "ข้อมูลอื่น";
  return `${VERBS[method] ?? method} · ${area}`;
}
