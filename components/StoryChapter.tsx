'use client';

import { useEffect, useRef } from "react";
import { Flame, Gift, HeartHandshake, Music } from "lucide-react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { Photo } from "./Photo";
import Rise from "./Words";

const tiles = [
  { photo: "m-ornaments", label: "Decorations" },
  { photo: "m-family", label: "Family" },
  { photo: "m-choir", label: "Carols" },
  { photo: "m-gifts", label: "Gifts" }
];
/** Where each tile comes from before the collage gathers: x, y (% of itself), rotation. */
const from = [[-160, 60, -18], [-120, 160, 14], [170, 80, 16], [130, 170, -12]];
/** Where it leaves to when the main photo opens. */
const away = [[-140, -40], [-120, 60], [140, -50], [120, 70]];

const moments = [
  { icon: Flame, title: "Candlelight worship", text: "One flame passed hand to hand." },
  { icon: Music, title: "Carols & choir", text: "Old songs, sung together." },
  { icon: HeartHandshake, title: "Fellowship", text: "A table with room for everyone." },
  { icon: Gift, title: "Gifts & joy", text: "Small surprises, big smiles." }
];

/** Chapter 04: a collage gathers, then its centre photo opens to fill the frame and the celebration's moments float in. */
export default function StoryChapter() {
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const ctx = gsap.context(() => {
      const tl = gsap.timeline({ defaults: { ease: "none" }, scrollTrigger: { trigger: root.current, start: "top 70%", end: "bottom bottom", scrub: still ? true : 0.6 } });
      if (still) {
        tl.fromTo(".cel-over", { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.1 }, 0.9);
        tl.to([".cel-head", ".cel-tile:not(.cel-main)"], { autoAlpha: 0, duration: 0.1 }, 0.85);
        tl.fromTo(".cel-main", { clipPath: "inset(40% 33% 8% 33% round 26px)" }, { clipPath: "inset(0% 0% 0% 0% round 32px)", duration: 0.1 }, 0.85);
        tl.set({}, {}, 1.4);
        return;
      }
      // The heading rises while the section is still arriving.
      tl.fromTo(".cel-head .rise-word", { yPercent: 115, rotation: 5 }, { yPercent: 0, rotation: 0, duration: 0.16, stagger: 0.02, ease: "power2.out" }, 0);
      tl.fromTo(".cel-head .lede", { autoAlpha: 0, y: 30 }, { autoAlpha: 1, y: 0, duration: 0.14 }, 0.1);
      // The collage gathers.
      tl.fromTo(".cel-main", { clipPath: "inset(66% 50% 34% 50% round 26px)" }, { clipPath: "inset(40% 33% 8% 33% round 26px)", duration: 0.3, ease: "power3.out" }, 0.08);
      tl.fromTo(".cel-main img", { scale: 1.4 }, { scale: 1.12, duration: 0.3 }, 0.08);
      gsap.utils.toArray<HTMLElement>(".cel-tile:not(.cel-main)").forEach((tile, i) => {
        const [x, y, r] = from[i];
        tl.fromTo(tile, { xPercent: x, yPercent: y, rotation: r, scale: 0.7, autoAlpha: 0 }, { xPercent: 0, yPercent: 0, rotation: i % 2 ? 3 : -3, scale: 1, autoAlpha: 1, duration: 0.34, ease: "power3.out" }, 0.12 + i * 0.04);
        tl.fromTo(tile.querySelector("img"), { yPercent: -10 }, { yPercent: 10, duration: 0.7 }, 0.12);
        const [ax, ay] = away[i];
        tl.to(tile, { xPercent: ax, yPercent: ay, scale: 1.25, rotation: 0, autoAlpha: 0, duration: 0.34, ease: "power2.in" }, 0.62 + i * 0.02);
      });
      // The centre photo opens to fill the frame.
      tl.to(".cel-head", { autoAlpha: 0, y: -80, duration: 0.2 }, 0.6);
      tl.to(".cel-main", { clipPath: "inset(0% 0% 0% 0% round 32px)", duration: 0.4, ease: "power2.inOut" }, 0.64);
      tl.to(".cel-main img", { scale: 1, duration: 0.5, ease: "power2.out" }, 0.64);
      tl.fromTo(".cel-shade", { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.2 }, 0.9);
      tl.fromTo(".cel-over", { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.05 }, 0.96);
      tl.fromTo(".cel-over .rise-word", { yPercent: 115, rotation: 5 }, { yPercent: 0, rotation: 0, duration: 0.14, stagger: 0.02, ease: "power2.out" }, 0.97);
      tl.fromTo(".cel-over .lede", { autoAlpha: 0, y: 30 }, { autoAlpha: 1, y: 0, duration: 0.14 }, 1.04);
      tl.fromTo(".moment", { x: 160, autoAlpha: 0, rotation: 6 }, { x: 0, autoAlpha: 1, rotation: 0, duration: 0.2, stagger: 0.05, ease: "power3.out" }, 1.02);
      tl.to(".moment", { y: (i) => -24 - i * 14, duration: 0.4, stagger: 0.02 }, 1.24);
      tl.to(".cel-main img", { scale: 1.06, xPercent: -2, duration: 0.5 }, 1.14);
      tl.set({}, {}, 1.65);
    }, root);
    return () => ctx.revert();
  }, []);

  return (
    <section id="celebration" ref={root} className="celebration">
      <div className="cel-stage">
        <div className="cel-head">
          <p className="eyebrow">Chapter 04 <i /> The Celebration</p>
          <Rise parts={["From Bethlehem to", { em: "our celebration." }]} />
          <p className="lede">Every December the story comes alive again, in light, music and the people we love.</p>
        </div>
        <figure className="cel-tile cel-main">
          <Photo name="celebration" sizes="100vw" />
          <i className="cel-shade" />
        </figure>
        {tiles.map(({ photo, label }, i) => (
          <figure className={`cel-tile cel-t${i}`} key={photo}>
            <Photo name={photo} small />
            <figcaption>{label}</figcaption>
          </figure>
        ))}
        <div className="cel-over">
          <div>
            <p className="eyebrow">Worship <i /> Joy <i /> Fellowship</p>
            <Rise parts={["A night that lights up", { gold: "every heart." }]} />
            <p className="lede">Candles, carols and laughter fill the hall. It is our favourite night of the year, and you are part of it.</p>
          </div>
          <ul className="moments">
            {moments.map(({ icon: Icon, title, text }) => <li className="moment glass-card" key={title}><span><Icon size={20} /></span><p><b>{title}</b>{text}</p></li>)}
          </ul>
        </div>
      </div>
    </section>
  );
}
