'use client';

import { useEffect, useRef, useState } from "react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import About from "./About";
import CelebrationGallery from "./CelebrationGallery";
import CinematicHero from "./CinematicHero";
import Cursor from "./Cursor";
import FloatingCTA from "./FloatingCTA";
import FloatingNavbar from "./FloatingNavbar";
import FloatingSideNavigation from "./FloatingSideNavigation";
import MemoryDiscovery from "./MemoryDiscovery";
import PremiumFooter from "./PremiumFooter";
import StoryChapter from "./StoryChapter";
import SiteQr from "./SiteQr";

/** Chapter ids in page order; the active one is the last whose top has passed the middle of the screen. */
const order = ["home", "story", "nativity", "celebration", "memories", "find", "about", "contact"];

export default function Experience() {
  const root = useRef<HTMLElement>(null);
  const [active, setActive] = useState("home");
  const [solid, setSolid] = useState(false);
  const [cta, setCta] = useState(false);

  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    const el = root.current!;
    const marks = order.map((id) => document.getElementById(id)!);
    const hero = document.getElementById("home")!;
    const find = document.getElementById("find")!;
    let raf = 0;
    const read = () => {
      raf = 0;
      const vh = window.innerHeight;
      let now = order[0];
      marks.forEach((mark, i) => { if (mark.getBoundingClientRect().top <= vh * 0.45) now = order[i]; });
      setActive(now);
      const heroEnd = hero.getBoundingClientRect().bottom;
      setSolid(heroEnd < vh * 0.98);
      const findTop = find.getBoundingClientRect().top;
      setCta(heroEnd < vh * 0.6 && findTop > vh * 0.7);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(read); };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    read();

    // Decode the story photos while the page is idle, so the first scroll does not wait for them.
    const warm = window.setTimeout(() => {
      el.querySelectorAll<HTMLImageElement>(".story img, .celebration img").forEach((img) => { img.loading = "eager"; img.decode().catch(() => {}); });
    }, 1400);

    const ctx = gsap.context(() => {
      gsap.to(".progress", { scaleX: 1, ease: "none", scrollTrigger: { start: 0, end: "max", scrub: true } });
    }, el);
    // Pins change the page height once photos load; measure again.
    const refresh = () => ScrollTrigger.refresh();
    window.addEventListener("load", refresh);
    document.fonts?.ready.then(refresh);

    return () => { window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll); window.removeEventListener("load", refresh); cancelAnimationFrame(raf); window.clearTimeout(warm); ctx.revert(); };
  }, []);

  return (
    <main ref={root}>
      <a className="skip" href="#celebration">Skip the story</a>
      <div className="progress" aria-hidden="true" />
      <Cursor />
      <FloatingNavbar active={active} solid={solid} />
      <FloatingSideNavigation active={active} />
      <FloatingCTA show={cta} />
      <CinematicHero />
      <StoryChapter />
      <CelebrationGallery />
      <MemoryDiscovery />
      <SiteQr className="home-qr" />
      <About />
      <PremiumFooter />
    </main>
  );
}
