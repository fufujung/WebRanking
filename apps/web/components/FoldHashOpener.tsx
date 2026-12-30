"use client";
import { useEffect } from "react";

/** Opens every folded section around the element a #link points to, then scrolls to it. */
export function FoldHashOpener() {
  useEffect(() => {
    const reveal = (hash: string, scroll: boolean) => {
      if (!hash || hash === "#") return;
      let el: HTMLElement | null = null;
      try { el = document.getElementById(decodeURIComponent(hash.slice(1))); } catch { return; }
      if (!el) return;
      let changed = false;
      for (let d: HTMLElement | null = el; d; d = d.parentElement) {
        if (d instanceof HTMLDetailsElement && d.classList.contains("fold") && !d.open) { d.open = true; changed = true; }
      }
      if (changed || scroll) el.scrollIntoView({ block: "start" });
    };
    reveal(window.location.hash, false);
    const onHash = () => reveal(window.location.hash, false);
    // A click on a link to the hash we are already on fires no hashchange, so catch clicks too.
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement | null)?.closest?.("a[href^='#']");
      if (a) reveal(a.getAttribute("href") ?? "", false);
    };
    window.addEventListener("hashchange", onHash);
    document.addEventListener("click", onClick);
    return () => { window.removeEventListener("hashchange", onHash); document.removeEventListener("click", onClick); };
  }, []);
  return null;
}
