import { fetchAll } from "@/lib/fetchAll";
import type { Tournament } from "@/lib/types";
import { ListHead } from "@/components/admin/ListParts";
import { OverlayLink } from "@/components/admin/PredictAdmin";
import { requireAdmin } from "@/lib/auth";

export const metadata = { title: "ทายผล" };

/** The prediction game's stream overlay link. Pairs, rounds and locks are set on each tournament's own page. */
export default async function AdminPredict() {
  await requireAdmin();
  const tournaments = await fetchAll<Tournament>("/tournaments");
  return (
    <>
      <ListHead title="ทายผล" sub="เหรียญทายผลเป็นของฟรี ซื้อขายไม่ได้ เปิด/ปิดคู่ทายผลได้ที่หน้าของแต่ละรายการ" action={{ href: "/predict", label: "ดูหน้าเว็บ" }} />
      <OverlayLink tournaments={tournaments.filter((t) => t.format && t.status !== "COMPLETED").map((t) => ({ id: t.id, name: t.name }))} />
    </>
  );
}
