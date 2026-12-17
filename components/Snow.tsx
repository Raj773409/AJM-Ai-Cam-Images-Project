'use client';

import { useEffect, useRef } from "react";

/** Soft falling snow on a canvas. Stops while off screen, and is not drawn at all with reduced motion. */
export default function Snow({ count = 110, className = "snow" }: { count?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const small = window.innerWidth < 700;
    const n = small ? Math.round(count * 0.45) : count;
    let w = 0, h = 0, raf = 0, visible = true, last = performance.now();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const flakes = Array.from({ length: n }, () => ({ x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 2.2, s: 0.25 + Math.random() * 0.7, d: Math.random() * Math.PI * 2 }));
    const size = () => {
      w = canvas.clientWidth; h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const frame = (now: number) => {
      const dt = Math.min(48, now - last) / 16.7;
      last = now;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = "#fff";
      for (const f of flakes) {
        f.d += 0.012 * dt;
        f.y += (f.s * dt) / h * (0.6 + f.r * 0.5);
        f.x += (Math.sin(f.d) * 0.25 * dt) / w;
        if (f.y > 1.02) { f.y = -0.02; f.x = Math.random(); }
        ctx.globalAlpha = 0.35 + f.r * 0.22;
        ctx.beginPath();
        ctx.arc(f.x * w, f.y * h, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      if (visible) raf = requestAnimationFrame(frame);
    };
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      cancelAnimationFrame(raf);
      if (visible) { last = performance.now(); raf = requestAnimationFrame(frame); }
    });
    size();
    seen.observe(canvas);
    const resize = new ResizeObserver(size);
    resize.observe(canvas);
    return () => { cancelAnimationFrame(raf); seen.disconnect(); resize.disconnect(); };
  }, [count]);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
