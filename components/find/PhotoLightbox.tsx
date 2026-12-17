'use client';

import { useEffect, useRef, type PointerEvent } from "react";
import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";
import { TIER_LABEL, type Photo } from "@/lib/client/api";

/** Fullscreen preview with keyboard, button and swipe navigation. */
export default function PhotoLightbox({ photos, index, onIndex, onClose }: { photos: Photo[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const start = useRef<number | null>(null);
  const photo = photos[index];
  const go = (d: number) => onIndex((index + d + photos.length) % photos.length);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prevOverflow; before?.focus?.(); };
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") go(1);
      if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  // Warm the neighbours so next/previous feel instant.
  useEffect(() => {
    for (const d of [1, -1]) {
      const p = photos[(index + d + photos.length) % photos.length];
      if (p) { const img = new Image(); img.src = p.urls.preview; }
    }
  }, [index, photos]);

  if (!photo) return null;
  const down = (e: PointerEvent) => { start.current = e.clientX; };
  const up = (e: PointerEvent) => {
    if (start.current === null) return;
    const dx = e.clientX - start.current;
    start.current = null;
    if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
  };

  return (
    <div className="lightbox fx-lightbox" role="dialog" aria-modal="true" aria-label={`Photo ${index + 1} of ${photos.length}`} onClick={onClose}>
      <div className="fx-lb-top" onClick={(e) => e.stopPropagation()}>
        <span className="fx-lb-count">{index + 1} / {photos.length}</span>
        <div>
          <a className="lb-btn fx-lb-act" href={`${photo.urls.full}?download=1`} download aria-label="Download full size"><Download size={20} /></a>
          <button ref={closeRef} className="lb-btn fx-lb-act" aria-label="Close" onClick={onClose}><X size={20} /></button>
        </div>
      </div>
      <figure onClick={(e) => e.stopPropagation()} onPointerDown={down} onPointerUp={up}>
        <img key={photo.id} src={photo.urls.preview} alt={photo.caption || `${photo.album} photo`} width={photo.width} height={photo.height} draggable={false} />
        <figcaption>
          <span><b>{photo.album}</b>{photo.tier ? `${TIER_LABEL[photo.tier]} · please check it's you` : photo.caption}</span>
          <a className="pill small" href={`${photo.urls.full}?download=1`} download>Download <span><Download size={15} /></span></a>
        </figcaption>
      </figure>
      {photos.length > 1 && (
        <>
          <button className="lb-btn lb-prev" aria-label="Previous photo" onClick={(e) => { e.stopPropagation(); go(-1); }}><ChevronLeft /></button>
          <button className="lb-btn lb-next" aria-label="Next photo" onClick={(e) => { e.stopPropagation(); go(1); }}><ChevronRight /></button>
        </>
      )}
    </div>
  );
}
