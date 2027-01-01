"use client";

import { useState, useTransition } from "react";
import Link from "@/components/LoadingLink";
import {
  addProductionItem,
  addTemplateItem,
  applyProductionTemplate,
  deleteProductionItem,
  deleteTemplateItem,
  moveProductionItem,
  moveTemplateItem,
  setProductionFolder,
  updateProductionItem,
  updateTemplateItem,
  type ProductionState,
} from "@/app/admin/productionActions";
import {
  isDriveUrl,
  kindLabel,
  kinds,
  stages,
  type ProductionItem,
  type ProductionKind,
  type ProductionStage,
  type ProductionTemplateItem,
  type ProductionView,
} from "@/lib/production";
import { fmtDateTime } from "@/lib/format";

type Busy = (fn: () => Promise<ProductionState>) => void;

function useBusy() {
  const [state, setState] = useState<ProductionState>();
  const [pending, start] = useTransition();
  const busy: Busy = (fn) => start(async () => setState(await fn()));
  return { state, pending, busy, setState };
}

function Message({ state }: { state: ProductionState }) {
  if (state?.error) return <div className="error" role="alert">{state.error}</div>;
  if (state?.ok) return <div className="success">{state.ok}</div>;
  return null;
}

function Progress({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="pc-progress" aria-label={`ทำแล้ว ${done} จาก ${total}`}>
      <div className="fb-bar-track" aria-hidden><div className="fb-bar-fill" style={{ width: `${pct}%` }} /></div>
      <span className="small"><strong>{done}/{total}</strong> <span className="muted">({pct}%)</span></span>
    </div>
  );
}

/** Name, kind and note: the same small form for adding and for editing an item. */
function ItemForm({
  stage,
  initial,
  submitLabel,
  withDrive,
  disabled,
  onSubmit,
  onCancel,
}: {
  stage: ProductionStage;
  initial?: { kind: ProductionKind; title: string; note: string | null };
  submitLabel: string;
  withDrive?: boolean;
  disabled: boolean;
  onSubmit: (v: { stage: ProductionStage; kind: ProductionKind; title: string; note: string | null; driveUrl?: string | null }) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [kind, setKind] = useState<ProductionKind>(initial?.kind ?? "ARTWORK");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [drive, setDrive] = useState("");
  return (
    <form
      className="pc-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!title.trim()) return;
        const ok = await onSubmit({ stage, kind, title, note: note || null, ...(withDrive ? { driveUrl: drive || null } : {}) });
        if (ok && !initial) {
          setTitle("");
          setNote("");
          setDrive("");
        }
      }}
    >
      <select value={kind} onChange={(e) => setKind(e.target.value as ProductionKind)} aria-label="ประเภทงาน">
        {kinds.map((k) => <option key={k.key} value={k.key}>{k.icon} {k.label}</option>)}
      </select>
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="ชื่องาน เช่น โปสเตอร์เปิดรับสมัคร" maxLength={120} aria-label="ชื่องาน" required />
      <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="หมายเหตุ (ไม่ใส่ก็ได้)" maxLength={500} aria-label="หมายเหตุ" />
      {withDrive && <input value={drive} onChange={(e) => setDrive(e.target.value)} placeholder="ลิงก์ Google Drive (ไม่ใส่ก็ได้)" inputMode="url" aria-label="ลิงก์ Google Drive" />}
      <div className="row">
        <button className="btn btn-sm btn-primary" type="submit" disabled={disabled || !title.trim()}>{submitLabel}</button>
        {onCancel && <button className="btn btn-sm" type="button" onClick={onCancel}>ยกเลิก</button>}
      </div>
    </form>
  );
}

/** A Google Drive link box that saves on Enter or when leaving the box. */
function DriveBox({ value, onSave, disabled, label }: { value: string | null; onSave: (v: string) => void; disabled: boolean; label: string }) {
  const [text, setText] = useState(value ?? "");
  const [shown, setShown] = useState(value ?? "");
  if ((value ?? "") !== shown) {
    setShown(value ?? "");
    setText(value ?? "");
  }
  const save = () => {
    if (text.trim() !== (value ?? "")) onSave(text.trim());
  };
  const bad = Boolean(text.trim()) && !isDriveUrl(text) && !/^(?:drive|docs)\.google\.com\//i.test(text.trim());
  return (
    <div className="pc-drive">
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            save();
          }
        }}
        placeholder="วางลิงก์ Google Drive"
        inputMode="url"
        aria-label={label}
        aria-invalid={bad || undefined}
        disabled={disabled}
      />
      {value && (
        <a className="btn btn-sm" href={value} target="_blank" rel="noreferrer noopener" title="เปิดใน Google Drive">เปิด</a>
      )}
    </div>
  );
}

function MoveButtons({ first, last, disabled, onMove }: { first: boolean; last: boolean; disabled: boolean; onMove: (d: "up" | "down") => void }) {
  return (
    <>
      <button className="btn btn-sm" type="button" aria-label="เลื่อนขึ้น" disabled={disabled || first} onClick={() => onMove("up")}>↑</button>
      <button className="btn btn-sm" type="button" aria-label="เลื่อนลง" disabled={disabled || last} onClick={() => onMove("down")}>↓</button>
    </>
  );
}

// ---------- One tournament's checklist ----------

function ChecklistRow({ tid, item, first, last, busy, pending }: { tid: string; item: ProductionItem; first: boolean; last: boolean; busy: Busy; pending: boolean }) {
  const [editing, setEditing] = useState(false);
  // The tick shows at once; it follows the saved value when the page refreshes, and goes back if saving failed.
  const [done, setDone] = useState(item.done);
  const [saved, setSaved] = useState(item.done);
  if (saved !== item.done) {
    setSaved(item.done);
    setDone(item.done);
  }
  const tick = (value: boolean) => {
    setDone(value);
    busy(async () => {
      const r = await updateProductionItem(tid, item.id, { done: value });
      if (r?.error) setDone(item.done);
      return r;
    });
  };
  if (editing) {
    return (
      <li className="pc-item pc-editing">
        <ItemForm
          stage={item.stage}
          initial={item}
          submitLabel="บันทึก"
          disabled={pending}
          onCancel={() => setEditing(false)}
          onSubmit={async (v) => {
            const r = await updateProductionItem(tid, item.id, { kind: v.kind, title: v.title, note: v.note });
            busy(async () => r);
            if (!r?.error) setEditing(false);
            return !r?.error;
          }}
        />
      </li>
    );
  }
  return (
    <li className={`pc-item${done ? " pc-done" : ""}`} data-testid="production-item">
      <label className="pc-check">
        <input type="checkbox" checked={done} disabled={pending} onChange={(e) => tick(e.target.checked)} />
        <span className="pc-text">
          <span className="pill pill-info pc-kind">{kindLabel[item.kind]}</span> <strong>{item.title}</strong>
          {item.note && <span className="muted small pc-note">{item.note}</span>}
          {item.done && item.doneAt && <span className="muted small pc-note">✓ {item.doneBy ?? "หลังบ้าน"} · {fmtDateTime(item.doneAt)}</span>}
        </span>
      </label>
      <DriveBox value={item.driveUrl} disabled={pending} label={`ลิงก์ Google Drive ของ ${item.title}`} onSave={(v) => busy(() => updateProductionItem(tid, item.id, { driveUrl: v || null }))} />
      <div className="pc-actions">
        <MoveButtons first={first} last={last} disabled={pending} onMove={(d) => busy(() => moveProductionItem(tid, item.id, d))} />
        <button className="btn btn-sm" type="button" disabled={pending} onClick={() => setEditing(true)}>แก้</button>
        <button
          className="btn btn-sm btn-danger"
          type="button"
          aria-label={`ลบ ${item.title}`}
          disabled={pending}
          onClick={() => confirm(`ลบ "${item.title}" ออกจากเช็กลิสต์ทัวร์นี้?`) && busy(() => deleteProductionItem(tid, item.id))}
        >
          ลบ
        </button>
      </div>
    </li>
  );
}

export function ProductionChecklist({ view }: { view: ProductionView }) {
  const { state, pending, busy } = useBusy();
  const tid = view.tournament.id;
  const s = view.summary;

  if (!view.created) {
    return (
      <div className="card stack" data-testid="production-empty">
        <strong>ยังไม่มีเช็กลิสต์งานของทัวร์นี้</strong>
        <p className="muted small" style={{ margin: 0 }}>
          กดปุ่มด้านล่างเพื่อคัดลอกรายการโพสต์ อาร์ตเวิร์ก และซีนจาก <Link href="/admin/production">เทมเพลตกลาง</Link> มาเป็นเช็กลิสต์ของทัวร์นี้ แล้วติ๊กทีละงานพร้อมใส่ลิงก์ไฟล์ใน Google Drive
          (ไฟล์อยู่ใน Drive เว็บเก็บแค่ลิงก์ เว็บไม่หนัก)
        </p>
        <div className="row">
          <button className="btn btn-primary" type="button" disabled={pending} onClick={() => busy(() => applyProductionTemplate(tid))}>สร้างเช็กลิสต์จากเทมเพลต</button>
        </div>
        <Message state={state} />
      </div>
    );
  }

  return (
    <div className="stack" data-testid="production-checklist">
      <div className="card stack">
        <div className="row between">
          <strong>{s.done === s.total && s.total ? "✅ งานครบแล้ว" : "ความคืบหน้างานผลิต"}</strong>
          <span className="muted small">{s.kinds.filter((k) => k.total).map((k) => `${kindLabel[k.kind]} ${k.total}`).join(" · ")}</span>
        </div>
        <Progress done={s.done} total={s.total} />
        <div className="stack" style={{ gap: 6 }}>
          <span className="small"><strong>📁 โฟลเดอร์ Google Drive ของทัวร์นี้</strong></span>
          <DriveBox value={view.driveUrl} disabled={pending} label="ลิงก์โฟลเดอร์ Google Drive ของทัวร์" onSave={(v) => busy(() => setProductionFolder(tid, v))} />
        </div>
        <div className="row">
          <button className="btn btn-sm" type="button" disabled={pending} onClick={() => busy(() => applyProductionTemplate(tid))}>เพิ่มงานที่ยังขาดจากเทมเพลต</button>
          <Link className="btn btn-sm" href="/admin/production">แก้เทมเพลตกลาง</Link>
        </div>
        <p className="muted small" style={{ margin: 0 }}>ใน Discord ผู้จัดดูและติ๊กงานได้ด้วย <code>/tour checklist</code></p>
        <Message state={state} />
      </div>

      {stages.map((st) => {
        const list = view.items.filter((x) => x.stage === st.key);
        const count = s.stages.find((x) => x.stage === st.key);
        return (
          <section key={st.key} className="card stack pc-stage" data-stage={st.key}>
            <div className="row between">
              <h3 style={{ margin: 0 }}>{st.label} <span className="muted small">({count?.done ?? 0}/{count?.total ?? 0})</span></h3>
              <span className="muted small">{st.hint}</span>
            </div>
            {list.length ? (
              <ul className="pc-list">
                {list.map((item, i) => (
                  <ChecklistRow key={item.id} tid={tid} item={item} first={i === 0} last={i === list.length - 1} busy={busy} pending={pending} />
                ))}
              </ul>
            ) : (
              <p className="muted small" style={{ margin: 0 }}>ยังไม่มีงานในช่วงนี้</p>
            )}
            <details>
              <summary className="small">+ เพิ่มงานในช่วงนี้ (เฉพาะทัวร์นี้)</summary>
              <ItemForm
                stage={st.key}
                submitLabel="เพิ่มงาน"
                withDrive
                disabled={pending}
                onSubmit={async (v) => {
                  const r = await addProductionItem(tid, v);
                  busy(async () => r);
                  return !r?.error;
                }}
              />
            </details>
          </section>
        );
      })}
    </div>
  );
}

// ---------- The standard list ----------

function TemplateRow({ item, first, last, busy, pending }: { item: ProductionTemplateItem; first: boolean; last: boolean; busy: Busy; pending: boolean }) {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <li className="pc-item pc-editing">
        <ItemForm
          stage={item.stage}
          initial={item}
          submitLabel="บันทึก"
          disabled={pending}
          onCancel={() => setEditing(false)}
          onSubmit={async (v) => {
            const r = await updateTemplateItem(item.id, { kind: v.kind, title: v.title, note: v.note });
            busy(async () => r);
            if (!r?.error) setEditing(false);
            return !r?.error;
          }}
        />
      </li>
    );
  }
  return (
    <li className="pc-item" data-testid="template-item">
      <span className="pc-text">
        <span className="pill pill-info pc-kind">{kindLabel[item.kind]}</span> <strong>{item.title}</strong>
        {item.note && <span className="muted small pc-note">{item.note}</span>}
      </span>
      <div className="pc-actions">
        <MoveButtons first={first} last={last} disabled={pending} onMove={(d) => busy(() => moveTemplateItem(item.id, d))} />
        <button className="btn btn-sm" type="button" disabled={pending} onClick={() => setEditing(true)}>แก้</button>
        <button
          className="btn btn-sm btn-danger"
          type="button"
          aria-label={`ลบ ${item.title}`}
          disabled={pending}
          onClick={() => confirm(`ลบ "${item.title}" ออกจากเทมเพลต? (ทัวร์ที่สร้างเช็กลิสต์ไปแล้วยังเก็บไว้)`) && busy(() => deleteTemplateItem(item.id))}
        >
          ลบ
        </button>
      </div>
    </li>
  );
}

export function ProductionTemplateEditor({ items }: { items: ProductionTemplateItem[] }) {
  const { state, pending, busy } = useBusy();
  return (
    <div className="stack" data-testid="production-template">
      <div className="card stack">
        <div className="row between">
          <strong>1 ทัวร์ต้องมีทั้งหมด {items.length} งาน</strong>
          <span className="muted small">
            {kinds.map((k) => ({ k, n: items.filter((x) => x.kind === k.key).length })).filter((x) => x.n).map((x) => `${x.k.icon} ${x.k.label} ${x.n}`).join(" · ")}
          </span>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          แก้รายการนี้ให้ตรงกับงานจริงของทีม แล้วไปที่หน้าแก้ไขทัวร์ แท็บ &ldquo;เช็กลิสต์งาน&rdquo; กด &ldquo;สร้างเช็กลิสต์จากเทมเพลต&rdquo; ทัวร์ที่สร้างไปแล้วไม่เปลี่ยนตาม กด &ldquo;เพิ่มงานที่ยังขาดจากเทมเพลต&rdquo; เพื่อดึงงานใหม่
        </p>
        <Message state={state} />
      </div>
      {stages.map((st) => {
        const list = items.filter((x) => x.stage === st.key);
        return (
          <section key={st.key} className="card stack pc-stage" data-stage={st.key}>
            <div className="row between">
              <h3 style={{ margin: 0 }}>{st.label} <span className="muted small">({list.length})</span></h3>
              <span className="muted small">{st.hint}</span>
            </div>
            {list.length ? (
              <ul className="pc-list">
                {list.map((item, i) => (
                  <TemplateRow key={item.id} item={item} first={i === 0} last={i === list.length - 1} busy={busy} pending={pending} />
                ))}
              </ul>
            ) : (
              <p className="muted small" style={{ margin: 0 }}>ยังไม่มีงานในช่วงนี้</p>
            )}
            <details>
              <summary className="small">+ เพิ่มงานในช่วงนี้</summary>
              <ItemForm
                stage={st.key}
                submitLabel="เพิ่มงาน"
                disabled={pending}
                onSubmit={async (v) => {
                  const r = await addTemplateItem(v);
                  busy(async () => r);
                  return !r?.error;
                }}
              />
            </details>
          </section>
        );
      })}
    </div>
  );
}
