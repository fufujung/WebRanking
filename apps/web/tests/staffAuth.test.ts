import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

process.env.SESSION_SECRET = "test-secret";
const sign = (v: string) => createHmac("sha256", "test-secret").update(v).digest("hex");

test("the admin cookie tells Bank from a helper, and forged or expired ones count as nobody", async () => {
  const { readCookie } = await import("../lib/adminCookie");
  const later = String(Date.now() + 60_000);
  const past = String(Date.now() - 1);
  // Bank's logins from before helpers existed still work.
  assert.deepEqual(readCookie(`${later}.${sign(later)}`), { owner: true });
  assert.deepEqual(readCookie(`${later}.owner.${sign(`${later}.owner`)}`), { owner: true });
  assert.deepEqual(readCookie(`${later}.s_abc123_4.${sign(`${later}.s_abc123_4`)}`), { owner: false, staffId: "abc123", version: 4 });
  // A helper can't turn their cookie into Bank's by editing it.
  assert.equal(readCookie(`${later}.owner.${sign(`${later}.s_abc123_4`)}`), null);
  assert.equal(readCookie(`${later}.${sign(`${later}.s_abc123_4`)}`), null);
  assert.equal(readCookie(`${past}.owner.${sign(`${past}.owner`)}`), null);
  assert.equal(readCookie(`${later}.s_bad-id_1.${sign(`${later}.s_bad-id_1`)}`), null);
  assert.equal(readCookie(undefined), null);
  assert.equal(readCookie("junk"), null);
});

test("a helper's logged change reads as a short Thai line", async () => {
  const { describeStaffAction } = await import("../lib/staffLog");
  assert.equal(describeStaffAction("LOGIN", "/"), "เข้าสู่ระบบ");
  assert.equal(describeStaffAction("POST", "/tournaments"), "เพิ่ม/สั่ง · ทัวร์นาเมนต์");
  assert.equal(describeStaffAction("PATCH", "/tournaments/x/bracket/y"), "แก้ · สายการแข่ง");
  assert.equal(describeStaffAction("DELETE", "/matches/1"), "ลบ · ผลการแข่ง");
  assert.equal(describeStaffAction("POST", "/zzz"), "เพิ่ม/สั่ง · ข้อมูลอื่น");
});
