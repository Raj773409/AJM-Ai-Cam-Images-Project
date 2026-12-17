'use client';

import { useEffect, useRef } from "react";
import { gsap } from "gsap";

/** With a mouse: a ring trails the pointer and grows over anything clickable, and pill buttons lean towards it. */
export default function Cursor() {
  const ring = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const el = ring.current!;
    const x = gsap.quickTo(el, "x", { duration: 0.45, ease: "power3.out" });
    const y = gsap.quickTo(el, "y", { duration: 0.45, ease: "power3.out" });
    let pulled: HTMLElement | null = null;
    const move = (event: PointerEvent) => {
      el.classList.add("is-on");
      x(event.clientX);
      y(event.clientY);
      const target = (event.target as Element).closest?.("a, button, label, input, select, textarea");
      el.classList.toggle("is-big", !!target);
      const pill = (event.target as Element).closest?.<HTMLElement>(".pill");
      if (pulled && pulled !== pill) { gsap.to(pulled, { x: 0, y: 0, duration: 0.5, ease: "elastic.out(1, .45)" }); pulled = null; }
      if (pill) {
        const box = pill.getBoundingClientRect();
        pulled = pill;
        gsap.to(pill, { x: (event.clientX - box.left - box.width / 2) * 0.2, y: (event.clientY - box.top - box.height / 2) * 0.3, duration: 0.35, ease: "power3.out" });
      }
    };
    const leave = () => el.classList.remove("is-on");
    window.addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", leave);
    return () => { window.removeEventListener("pointermove", move); document.documentElement.removeEventListener("pointerleave", leave); };
  }, []);

  return <div ref={ring} className="cursor" aria-hidden="true" />;
}
