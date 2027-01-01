import { api } from "@/lib/api";
import { requireOwner } from "@/lib/auth";
import type { StaffAccountInfo, StaffLogEntry } from "@/lib/types";
import { StaffManager } from "@/components/admin/StaffManager";

export const metadata = { title: "ไอดีผู้ช่วย" };

export default async function StaffPage() {
  await requireOwner();
  const [{ data: accounts }, { data: log }] = await Promise.all([
    api<{ data: StaffAccountInfo[] }>("/staff"),
    api<{ data: StaffLogEntry[] }>("/staff/log?limit=200"),
  ]);
  return (
    <>
      <h1>ไอดีผู้ช่วย</h1>
      <p className="muted">
        สร้างไอดีให้ลูกน้องเข้าหลังบ้าน ผู้ช่วยจัดทัวร์ โพสต์ทัวร์ เช็คสาย ลงผล และตัดสินเรื่องการแข่งได้ทั้งหมด
        แต่แตะโฆษณา API key ตั้งค่าเว็บ เกม ถังขยะ และหน้านี้ไม่ได้
      </p>
      <StaffManager accounts={accounts} log={log} />
    </>
  );
}
