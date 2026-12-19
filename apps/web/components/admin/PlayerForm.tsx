"use client";

import { useFormAction } from "./useFormAction";
import { useState } from "react";
import { savePlayer } from "@/app/admin/actions";
import type { Game, Player } from "@/lib/types";
import { GameSelect } from "./GameForms";
import { ImageDrop } from "../ImageDrop";
import { TeamPicker, type PickerTeam } from "../TeamPicker";
import { PositionSelect } from "@/components/PositionSelect";

export function PlayerForm({ player, teams, games, defaultTeamId }: { player?: Player; teams: PickerTeam[]; games: Game[]; defaultTeamId?: string }) {
  const [state, onSubmit, pending] = useFormAction(savePlayer.bind(null, player?.id ?? null), undefined);
  const [avatar, setAvatar] = useState<string | null>(player?.avatarUrl ?? null);
  const [teamId, setTeamId] = useState<string | null>(player?.teamId ?? defaultTeamId ?? null);
  const [gameId, setGameId] = useState(player?.gameId ?? (games.length === 1 ? games[0].id : ""));
  return (
    <form onSubmit={onSubmit} className="form card">
      <div className="form-row">
        <label>ชื่อผู้เล่น *<input name="name" required maxLength={100} defaultValue={player?.name} autoFocus={!player} /></label>
        <label>ชื่อในเกม / ชื่อเล่น<input name="nickname" maxLength={100} defaultValue={player?.nickname ?? ""} /></label>
      </div>
      <div className="form-row">
        <label>
          UID ในเกม
          <input name="uid" maxLength={40} defaultValue={player?.uid ?? ""} placeholder="เช่น 812345678" inputMode="numeric" />
          <span className="muted small">UID เดิมคือคนเดิม เปลี่ยนชื่อในเกมได้ สถิติและ MMR ยังต่อเนื่อง</span>
        </label>
        <label>Server<input name="server" maxLength={40} defaultValue={player?.server ?? ""} placeholder="เช่น Asia" /></label>
        {games.length > 0 && <label>เกม<select name="gameId" value={gameId} onChange={(e) => setGameId(e.target.value)}><option value="">ไม่ระบุ</option>{games.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>}
      </div>
      <div className="form-row">
        <label>
          ทีม
          <TeamPicker teams={teams} value={teamId} onChange={setTeamId} name="teamId" placeholder="ไม่มีสังกัด (พิมพ์เพื่อหาทีม)" />
        </label>
        <PositionSelect key={gameId} value={player?.role} positions={games.find((g) => g.id === gameId)?.positions} />
        <label>ประเทศ<input name="country" maxLength={60} defaultValue={player?.country ?? ""} /></label>
      </div>
      <label>
        รูปโปรไฟล์
        <ImageDrop name="avatarUrl" value={avatar} onChange={setAvatar} compact label="ลากรูปมาวาง หรือคลิกเพื่อเลือกไฟล์" />
      </label>
      {state?.error && <div className="error">{state.error}</div>}
      <div className="row">
        <button className="btn btn-primary" disabled={pending}>{pending ? "กำลังบันทึก…" : player ? "บันทึกการแก้ไข" : "เพิ่มผู้เล่น"}</button>
        {!player && (
          <button className="btn" name="another" value="1" disabled={pending}>บันทึกแล้วเพิ่มคนต่อไป</button>
        )}
      </div>
    </form>
  );
}
