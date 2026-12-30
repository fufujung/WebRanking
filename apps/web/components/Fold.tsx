import type { ReactNode } from "react";

/**
 * A long list on a public page that folds away under its heading (Bank, 2026-12-30:
 * "the tournament page has too much on it"). Native <details>, so it works without
 * JavaScript; FoldHashOpener opens it when a link points inside it.
 */
export function Fold({ id, className, title, count, open = false, children, level = 2 }: {
  id?: string;
  className?: string;
  title: ReactNode;
  /** Short size note shown next to the title, e.g. "32 ทีม". */
  count?: ReactNode;
  open?: boolean;
  children: ReactNode;
  level?: 2 | 3;
}) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <details id={id} className={className ? `fold ${className}` : "fold"} open={open}>
      <summary>
        <Heading className="fold-title">{title}{count !== undefined && count !== null && count !== "" && <span className="fold-count"> ({count})</span>}</Heading>
        <span className="fold-hint" aria-hidden="true"><span className="fold-hint-open">กดเพื่อดู</span><span className="fold-hint-close">ย่อ</span></span>
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}
