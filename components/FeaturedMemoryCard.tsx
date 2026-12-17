'use client';

import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { featured } from "./data";

/** Hero card that steps through featured memories, on its own every few seconds or with the arrows. */
export default function FeaturedMemoryCard() {
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(false);
  const memory = featured[at];

  useEffect(() => {
    if (paused || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setTimeout(() => setAt((at + 1) % featured.length), 5200);
    return () => window.clearTimeout(timer);
  }, [at, paused]);

  const step = (by: number) => setAt((at + by + featured.length) % featured.length);

  return (
    <article className="hero-card featured" onPointerEnter={() => setPaused(true)} onPointerLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
      <div className="featured-thumb">
        <img key={memory.photo} src={`/scenes/${memory.photo}-900.webp`} alt="" loading="lazy" decoding="async" />
        <span className="featured-tag">{memory.tag}</span>
      </div>
      <div className="featured-body">
        <p className="count"><span>Featured memories</span> {String(at + 1).padStart(2, "0")} / {String(featured.length).padStart(2, "0")}</p>
        <h3 aria-live="polite">{memory.title}</h3>
        <p>{memory.place}</p>
        <div className="featured-dots" aria-hidden="true">{featured.map((m, i) => <i key={m.photo} className={i === at ? (paused ? "on still" : "on") : undefined} />)}</div>
        <div className="featured-nav">
          <a href="#memories">View memories <ArrowRight size={14} /></a>
          <button onClick={() => step(-1)} aria-label="Previous memory"><ArrowLeft size={16} /></button>
          <button onClick={() => step(1)} aria-label="Next memory"><ArrowRight size={16} /></button>
        </div>
      </div>
    </article>
  );
}
