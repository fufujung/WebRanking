import { api } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { ListHead } from "@/components/admin/ListParts";
import { ProductionTemplateEditor } from "@/components/admin/ProductionChecklist";
import type { ProductionTemplateItem } from "@/lib/production";

export const metadata = { title: "เทมเพลตงานผลิต" };

/** The standard list of posts, artworks and scenes every tournament needs; each tournament copies it into its checklist. */
export default async function AdminProductionTemplate() {
  await requireAdmin();
  const { data } = await api<{ data: ProductionTemplateItem[] }>("/production/template");
  return (
    <>
      <ListHead title="เทมเพลตงานผลิต" sub="1 ทัวร์ต้องมีโพสต์ อาร์ตเวิร์ก และซีนอะไรบ้าง แบ่งตามช่วงของทัวร์ ใช้เป็นเช็กลิสต์ของทุกทัวร์ ไฟล์จริงเก็บใน Google Drive" />
      <ProductionTemplateEditor items={data} />
    </>
  );
}
