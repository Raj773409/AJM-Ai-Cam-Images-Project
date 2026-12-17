'use client';

import { useEffect, useState } from "react";
import { ArrowUpRight, Menu, X } from "lucide-react";
import Brand from "./Logo";
import { navItems } from "./data";

/** Brand on the left, a floating pill of links in the middle, Find Photos on the right. A sheet on small screens. */
export default function FloatingNavbar({ active, solid }: { active: string; solid: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    document.documentElement.classList.toggle("menu-open", open);
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);

  // The story's chapters (#story, #nativity) all light up "Story".
  const current = active === "nativity" ? "story" : active === "find" ? "memories" : active;

  return (
    <header className={`site-header ${solid ? "is-solid" : ""} ${open ? "is-open" : ""}`}>
      <Brand />
      <nav className="nav-pill" aria-label="Main">
        {navItems.map(([id, label]) => <a key={id} href={`#${id}`} className={current === id ? "active" : undefined} aria-current={current === id ? "true" : undefined} onClick={() => setOpen(false)}>{label}</a>)}
      </nav>
      <a className="pill small header-cta" href="#find">Find Photos <span><ArrowUpRight size={15} /></span></a>
      <button className="menu-toggle" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="mobile-menu" aria-label={open ? "Close menu" : "Open menu"}>{open ? <X size={20} /> : <Menu size={20} />}</button>
      <div id="mobile-menu" className="sheet" hidden={!open}>
        {navItems.map(([id, label], i) => <a key={id} href={`#${id}`} style={{ transitionDelay: `${0.05 + i * 0.04}s` }} onClick={() => setOpen(false)}><small>{String(i + 1).padStart(2, "0")}</small>{label}</a>)}
        <a className="pill" href="#find" onClick={() => setOpen(false)}>Find My Photos <span><ArrowUpRight size={17} /></span></a>
      </div>
    </header>
  );
}
