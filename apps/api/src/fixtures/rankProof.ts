/** Tests: an uploaded rank screenshot that solo sign-ups can point at. Import after UPLOAD_DIR is set. */
import fs from "node:fs";
import path from "node:path";
import { UPLOAD_DIR } from "../lib/uploads.js";

export const RANK_PROOF = "/uploads/test-rank-proof.png";
fs.writeFileSync(path.join(UPLOAD_DIR, "test-rank-proof.png"), fs.readFileSync(new URL("./scoreboard.png", import.meta.url)));
