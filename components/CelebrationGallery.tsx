'use client';

import { useEffect, useRef } from "react";
import { ArrowUpRight, Download, Heart } from "lucide-react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { memories } from "./data";
import Rise from "./Words";

/**
 * Chapter 05: memories on a sideways track. On wide screens the section pins and the track follows the scroll;
 * each photo is unmasked as it enters and drifts inside its frame. On narrow screens the photos stack and reveal in turn.
 */
export default function CelebrationGallery() {
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    const mm = gsap.matchMedia(root);
    mm.add({ wide: "(min-width: 861px) and (prefers-reduced-motion: no-preference)", narrow: "(max-width: 860px) and (prefers-reduced-motion: no-preference)" }, (context) => {
      const track = root.current!.querySelector<HTMLElement>(".mem-track")!;
      const cards = gsap.utils.toArray<HTMLElement>(".mem-card");
      gsap.fromTo(".mem-intro .rise-word", { yPercent: 115, rotation: 5 }, { yPercent: 0, rotation: 0, duration: 1, stagger: 0.04, ease: "power3.out", scrollTrigger: { trigger: root.current, start: "top 65%" } });
      if (context.conditions?.wide) {
        const distance = () => track.scrollWidth - window.innerWidth;
        const slide = gsap.to(track, { x: () => -distance(), ease: "none", scrollTrigger: { trigger: root.current, start: "top top", end: () => `+=${distance()}`, pin: true, scrub: 0.6, invalidateOnRefresh: true, anticipatePin: 1 } });
        gsap.to(".mem-bar b", { scaleX: 1, ease: "none", scrollTrigger: { trigger: root.current, start: "top top", end: () => `+=${distance()}`, scrub: true, invalidateOnRefresh: true } });
        cards.forEach((card, i) => {
          const photo = card.querySelector(".mem-photo")!;
          gsap.fromTo(photo, { clipPath: i % 2 ? "inset(0% 0% 100% 0% round 26px)" : "inset(100% 0% 0% 0% round 26px)" }, { clipPath: "inset(0% 0% 0% 0% round 26px)", ease: "power2.out", scrollTrigger: { trigger: card, containerAnimation: slide, start: "left 96%", end: "left 55%", scrub: true } });
          gsap.fromTo(card.querySelector("img"), { xPercent: -10, scale: 1.25 }, { xPercent: 10, scale: 1.1, ease: "none", scrollTrigger: { trigger: card, containerAnimation: slide, start: "left right", end: "right left", scrub: true } });
          gsap.fromTo(card.querySelectorAll(".mem-meta > *"), { y: 30, autoAlpha: 0 }, { y: 0, autoAlpha: 1, stagger: 0.08, ease: "power2.out", scrollTrigger: { trigger: card, containerAnimation: slide, start: "left 80%", end: "left 50%", scrub: true } });
          gsap.to(card, { y: i % 2 ? -26 : 26, rotation: i % 2 ? 1.2 : -1.2, ease: "none", scrollTrigger: { trigger: card, containerAnimation: slide, start: "left right", end: "right left", scrub: true } });
        });
        gsap.fromTo(".mem-end > *", { y: 50, autoAlpha: 0 }, { y: 0, autoAlpha: 1, stagger: 0.1, scrollTrigger: { trigger: ".mem-end", containerAnimation: slide, start: "left 85%", end: "left 45%", scrub: true } });
      } else {
        cards.forEach((card) => {
          gsap.fromTo(card.querySelector(".mem-photo"), { clipPath: "inset(30% 8% 30% 8% round 22px)" }, { clipPath: "inset(0% 0% 0% 0% round 22px)", ease: "power2.out", scrollTrigger: { trigger: card, start: "top 92%", end: "top 45%", scrub: true } });
          gsap.fromTo(card.querySelector("img"), { scale: 1.3 }, { scale: 1, ease: "none", scrollTrigger: { trigger: card, start: "top bottom", end: "bottom top", scrub: true } });
        });
      }
    });
    return () => mm.revert();
  }, []);

  return (
    <section id="memories" ref={root} className="memories">
      <div className="mem-track">
        <div className="mem-intro">
          <p className="eyebrow">Chapter 05 <i /> Your Memories</p>
          <Rise parts={["Every smile,", "every candle,", { em: "beautifully kept." }]} />
          <p className="lede">Scroll through the moments of our Christmas celebrations. Your photos are waiting for you at the end.</p>
          <p className="mem-hint"><span /> Scroll to explore</p>
        </div>
        {memories.map(({ photo, title, place, tag, shape = "square" }, i) => (
          <article className={`mem-card is-${shape}`} key={photo}>
            <div className="mem-photo">
              <img src={`/scenes/${photo}-900.webp`} alt={`${title}, ${place}`} loading="lazy" decoding="async" />
              <span className="mem-tag">{tag}</span>
              <span className="mem-actions" aria-hidden="true"><i><Heart size={15} /></i><i><Download size={15} /></i></span>
            </div>
            <div className="mem-meta">
              <span className="mem-num">{String(i + 1).padStart(2, "0")}</span>
              <h3>{title}</h3>
              <p>{place}</p>
            </div>
          </article>
        ))}
        <div className="mem-end">
          <p className="eyebrow">Were you there?</p>
          <h3>Your photos are <em>waiting.</em></h3>
          <a className="pill" href="#find">Find My Photos <span><ArrowUpRight size={17} /></span></a>
        </div>
      </div>
      <div className="mem-bar" aria-hidden="true"><b /></div>
    </section>
  );
}
