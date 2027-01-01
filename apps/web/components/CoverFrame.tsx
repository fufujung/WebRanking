/* eslint-disable @next/next/no-img-element */

/**
 * A tournament cover in a square (1:1) frame. A picture of any shape is shown whole (never cut or
 * stretched); any space left around it is filled with a blurred copy of the same picture.
 */
export function CoverFrame({ src, alt, className = "", lazy = true }: { src: string; alt: string; className?: string; lazy?: boolean }) {
  return (
    <div className={`cover-frame ${className}`}>
      <img className="cover-frame-bg" src={src} alt="" aria-hidden="true" loading={lazy ? "lazy" : undefined} />
      <img className="cover-frame-img" src={src} alt={alt} loading={lazy ? "lazy" : undefined} />
    </div>
  );
}
