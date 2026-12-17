'use client';

import { useEffect, useRef, type ReactNode } from "react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { Photo } from "./Photo";

/**
 * A rounded photo that opens from a smaller mask as it arrives and drifts inside its frame while it crosses the screen.
 * `depth` is how far the photo travels, as a share of its height.
 */
export default function ParallaxImage({ name, alt = "", sizes, depth = 0.1, className = "", children }: { name: string; alt?: string; sizes?: string; depth?: number; className?: string; children?: ReactNode }) {
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const el = root.current!;
    const img = el.querySelector("img")!;
    const ctx = gsap.context(() => {
      gsap.fromTo(img, { yPercent: -depth * 100, scale: 1 + depth * 2 }, { yPercent: depth * 100, scale: 1 + depth * 0.5, ease: "none", scrollTrigger: { trigger: el, start: "top bottom", end: "bottom top", scrub: true } });
      gsap.fromTo(el, { clipPath: "inset(16% 12% 16% 12% round 40px)" }, { clipPath: "inset(0% 0% 0% 0% round 30px)", ease: "power2.out", scrollTrigger: { trigger: el, start: "top 92%", end: "top 35%", scrub: true } });
    }, el);
    return () => ctx.revert();
  }, [depth]);

  return (
    <figure ref={root} className={`parallax ${className}`}>
      <Photo name={name} alt={alt} sizes={sizes} />
      {children}
    </figure>
  );
}
