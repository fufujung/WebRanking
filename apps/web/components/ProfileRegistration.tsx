"use client";

import { useActionState, useState } from "react";
import Link from "@/components/LoadingLink";
import {
  claimRegistrationPlayer,
  savePlayerRegistration,
} from "@/app/me/registrationActions";
import { defaultPositions } from "@/lib/solo";
import type { Game, GameRank, MyCharacter } from "@/lib/types";

type Props = {
  games: Game[];
  characters: MyCharacter[];
  registeredGameIds: string[];
  ranksByGame: Record<string, GameRank[]>;
  initialGameId?: string;
  next: string;
};

export function ProfileRegistration({
  games,
  characters,
  registeredGameIds,
  ranksByGame,
  initialGameId,
  next,
}: Props) {
  const validInitialGame = games.some((g) => g.id === initialGameId)
    ? initialGameId
    : undefined;
  const [gameId, setGameId] = useState(validInitialGame ?? "");
  const initialPlayer = characters.find(
    (p) => p.game?.id === initialGameId || (initialGameId && !p.game),
  );
  const [step, setStep] = useState<1 | 2 | 3>(
    validInitialGame ? (initialPlayer ? 3 : 2) : 1,
  );
  const [claimState, claim, claiming] = useActionState(
    claimRegistrationPlayer,
    undefined,
  );
  const [profileState, save, saving] = useActionState(
    savePlayerRegistration,
    undefined,
  );
  const game = games.find((g) => g.id === gameId);
  const players = characters.filter((p) => p.game?.id === gameId || !p.game);
  const [playerId, setPlayerId] = useState(initialPlayer?.id ?? "");
  const player = players.find((p) => p.id === playerId) ?? players[0];
  const positions = game?.positions ?? defaultPositions;
  const ranks = ranksByGame[gameId] ?? [];
  const setupParams = new URLSearchParams({ gameId, next });

  function chooseGame() {
    if (!game || registeredGameIds.includes(game.id)) return;
    const first = characters.find((p) => p.game?.id === gameId || !p.game);
    setPlayerId(first?.id ?? "");
    setStep(first ? 3 : 2);
  }

  return (
    <div className="profile-setup">
      <section
        className="profile-setup-card"
        aria-labelledby="profile-setup-title"
      >
        <div className="profile-setup-heading">
          <div>
            <h1 id="profile-setup-title">
              {step === 1
                ? "เลือกเกมที่คุณต้องการเพิ่มโปรไฟล์"
                : step === 2
                  ? "เพิ่มโปรไฟล์เกม"
                  : "เพิ่มข้อมูลตัวละคร"}
            </h1>
            <p>
              {step === 1 ? (
                "เลือกได้เพียง 1 เกม"
              ) : (
                <>
                  เกมที่เลือก: <strong>{game?.name ?? "ไม่พบเกม"}</strong>
                </>
              )}
            </p>
          </div>
          <span className="profile-setup-step">ขั้นตอน {step} / 3</span>
        </div>

        {step === 1 && (
          <>
            <fieldset className="profile-setup-games">
              <legend className="sr-only">เลือกเกม</legend>
              {games.map((item) => {
                const registered = registeredGameIds.includes(item.id);
                return (
                  <label
                    className={`profile-setup-game${registered ? " profile-setup-game-disabled" : ""}`}
                    key={item.id}
                  >
                    <input
                      type="radio"
                      name="setupGame"
                      value={item.id}
                      checked={!registered && gameId === item.id}
                      disabled={registered}
                      onChange={() => setGameId(item.id)}
                    />
                    <span>
                      <strong>{item.name}</strong>
                      {registered && <small>มีโปรไฟล์แล้ว</small>}
                    </span>
                  </label>
                );
              })}
              {!games.length && (
                <p className="muted">ยังไม่มีเกมที่เปิดให้เพิ่มโปรไฟล์</p>
              )}
              {games.length > 0 &&
                games.every((item) => registeredGameIds.includes(item.id)) && (
                  <p className="muted">คุณมีโปรไฟล์ครบทุกเกมที่แสดงแล้ว</p>
                )}
            </fieldset>
            <div className="profile-setup-actions">
              <Link className="btn" href={next}>
                ยกเลิก
              </Link>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!game || registeredGameIds.includes(game.id)}
                onClick={chooseGame}
              >
                ถัดไป
              </button>
            </div>
          </>
        )}

        {step === 2 && (
          <form action={claim} className="profile-setup-form">
            <input type="hidden" name="gameId" value={gameId} />
            <input
              type="hidden"
              name="next"
              value={`/me/player?${setupParams}`}
            />
            <label>
              ชื่อในเกม
              <input
                name="name"
                maxLength={100}
                placeholder="กรอกชื่อที่ใช้ในเกม"
                required={claimState?.needsName}
              />
            </label>
            <label>
              UID
              <input
                name="uid"
                required
                maxLength={40}
                placeholder="กรอก UID ของคุณ"
              />
              <small>ดู UID ได้จากหน้าโปรไฟล์ในเกม</small>
            </label>
            {claimState?.error && (
              <p role="alert" className="error">
                {claimState.error}
              </p>
            )}
            {claimState?.ok && (
              <p role="status" className="success">
                {claimState.ok}
              </p>
            )}
            <div className="profile-setup-actions">
              <button type="button" className="btn" onClick={() => setStep(1)}>
                ย้อนกลับ
              </button>
              <button className="btn btn-primary" disabled={claiming || !game}>
                {claiming ? "กำลังตรวจสอบ…" : "บันทึกโปรไฟล์"}
              </button>
            </div>
          </form>
        )}

        {step === 3 && (
          <form action={save} className="profile-setup-form">
            <input type="hidden" name="gameId" value={gameId} />
            <input type="hidden" name="next" value={next} />
            {players.length > 1 ? (
              <label>
                ตัวละคร
                <select
                  name="playerId"
                  value={player?.id ?? ""}
                  onChange={(e) => setPlayerId(e.target.value)}
                >
                  {players.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <input type="hidden" name="playerId" value={player?.id ?? ""} />
            )}
            <div key={player?.id}>
              {positions.length ? (
                <label>
                  ตำแหน่งที่เล่น
                  <select
                    name="position"
                    required
                    defaultValue={
                      positions.some((p) => p.id === player?.role)
                        ? player!.role!
                        : ""
                    }
                  >
                    <option value="" disabled>
                      เลือกตำแหน่งที่เล่น
                    </option>
                    {positions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <input type="hidden" name="position" value="ALL" />
              )}
              <label>
                แรงค์ปัจจุบัน
                <select
                  name="inGameRank"
                  required
                  defaultValue={
                    ranks.some((r) => r.name === player?.inGameRank)
                      ? player!.inGameRank!
                      : ""
                  }
                >
                  <option value="" disabled>
                    เลือกแรงค์ในเกม
                  </option>
                  {ranks.map((r) => (
                    <option key={r.name} value={r.name}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {!ranks.length && (
              <p className="profile-setup-help">
                ผู้จัดยังไม่ได้ตั้งแรงค์ของเกมนี้
                โปรดรอการตั้งค่าก่อนสมัครเดี่ยว
              </p>
            )}
            {profileState?.error && (
              <p role="alert" className="error">
                {profileState.error}
              </p>
            )}
            <div className="profile-setup-actions">
              <button type="button" className="btn" onClick={() => setStep(1)}>
                ย้อนกลับ
              </button>
              <button
                className="btn btn-primary"
                disabled={saving || !player || !ranks.length}
              >
                {saving ? "กำลังบันทึก…" : "บันทึกโปรไฟล์"}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
