'use client';

import { useEffect, useRef } from "react";
import { Check, Download, Layers } from "lucide-react";
import { TIER_LABEL, type Photo } from "@/lib/client/api";

type Props = {
  photos: Photo[];
  loading?: boolean;
  skeletons?: number;
  selected?: Set<string>;
  onToggle?: (id: string) => void;
  onOpen: (index: number) => void;
  onMore?: () => void;
  hasMore?: boolean;
};

/** Masonry grid: thumbnails first (480 px WebP), sized boxes so nothing jumps while images load. */
export default function PhotoGrid({ photos, loading, skeletons = 8, selected, onToggle, onOpen, onMore, hasMore }: Props) {
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!onMore || !hasMore || !sentinel.current) return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) onMore(); }, { rootMargin: "600px" });
    io.observe(sentinel.current);
    return () => io.disconnect();
  }, [onMore, hasMore, photos.length]);

  return (
    <>
      <ul className="fp-grid fx-grid" aria-busy={loading}>
        {photos.map((p, i) => {
          const on = selected?.has(p.id);
          return (
            <li key={p.id} className={on ? "is-selected" : undefined} style={{ animationDelay: `${Math.min(i % 24, 12) * 0.04}s` }}>
              <button className="fx-open" onClick={() => onOpen(i)} aria-label={`Open photo ${i + 1}${p.tier ? `, ${TIER_LABEL[p.tier]}` : ""}`}>
                <img src={p.urls.thumb} alt={p.caption || `${p.album} photo`} width={p.width} height={p.height} loading="lazy" decoding="async" style={{ aspectRatio: `${p.width} / ${p.height}` }} />
              </button>
              {onToggle && (
                <label className="fx-select" title={on ? "Selected" : "Select"}>
                  <input type="checkbox" checked={!!on} onChange={() => onToggle(p.id)} aria-label={`Select photo ${i + 1}`} />
                  <span><Check size={14} /></span>
                </label>
              )}
              <div>
                <b>{p.album}</b>
                <span>
                  {p.tier ? <em className={`fx-tier is-${p.tier}`}>{TIER_LABEL[p.tier]}</em> : p.caption}
                  {!!p.duplicates && <small className="fx-dupes" title="Near-identical shots folded into this one"><Layers size={12} /> +{p.duplicates}</small>}
                </span>
              </div>
              <a href={`${p.urls.full}?download=1`} download aria-label={`Download photo ${i + 1}`}><Download size={16} /></a>
            </li>
          );
        })}
        {loading && Array.from({ length: skeletons }, (_, i) => <li key={`s${i}`} className="fx-skeleton" aria-hidden="true" style={{ height: `${180 + ((i * 53) % 120)}px` }} />)}
      </ul>
      {onMore && hasMore && <div ref={sentinel} className="fx-sentinel"><button className="ghost" onClick={onMore} disabled={loading}>Load more</button></div>}
    </>
  );
}
