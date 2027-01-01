import { AdForm } from "@/components/admin/AdForm";
import { requireOwner } from "@/lib/auth";

export const metadata = { title: "เพิ่มโฆษณา" };

export default async function NewAd() {
  await requireOwner();
  return (
    <>
      <h1>เพิ่มโฆษณา</h1>
      <AdForm />
    </>
  );
}
