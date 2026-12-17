'use client';

import { useEffect, useRef } from "react";
import { ArrowDown, ArrowUpRight, BookOpen, MapPin, Moon, Sparkles } from "lucide-react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import ExperienceCards from "./ExperienceCards";
import FeaturedMemoryCard from "./FeaturedMemoryCard";
import { Photo } from "./Photo";
import Rise from "./Words";
import Snow from "./Snow";
import Star from "./Star";

/** Timeline length: chapter i is fully shown at time i, with a short hold after the last one. */
const LENGTH = 2.45;
/** Where the star rests over Bethlehem, as a share of the frame. The nativity opens from here. */
const STAR = { x: 0.64, y: 0.17 };
/** Where it starts, over the mountains (matches .hero-star in the CSS). */
const HOME = { x: 0.76, y: 0.25 };

const journey = [
  { icon: MapPin, text: "The journey to Bethlehem" },
  { icon: Moon, text: "No room at the inn" },
  { icon: Sparkles, text: "A manger made ready" }
];

/** Anchor for a chapter inside the pinned story, so #story and #nativity land where that chapter is fully shown. */
const Anchor = ({ id, at }: { id: string; at: number }) => <span id={id} className="anchor" style={{ top: `calc((100% - 100svh) * ${at / LENGTH})` }} />;

export default function CinematicHero() {
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const ctx = gsap.context(() => {
      const frame = root.current!.querySelector<HTMLElement>(".frame")!;
      const W = () => frame.offsetWidth, H = () => frame.offsetHeight;
      const copies = gsap.utils.toArray<HTMLElement>(".chapter");
      const tl = gsap.timeline({ defaults: { ease: "none" }, scrollTrigger: { trigger: root.current, start: "top top", end: "bottom bottom", scrub: still ? true : 0.6, invalidateOnRefresh: true } });

      if (still) {
        tl.fromTo(".scene-town", { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.2 }, 0.5);
        tl.fromTo(".scene-nativity", { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.2 }, 1.5);
        tl.to(".hero-star", { autoAlpha: 0, duration: 0.2 }, 1.5);
      } else {
        // 01 -> 02: the mountains slide away under us while the star grows into the centre, then floods the frame with light.
        tl.fromTo(".scene-peak img", { scale: 1.04, yPercent: 0 }, { scale: 1.5, yPercent: 7, duration: 0.62, ease: "power1.in" }, 0);
        tl.to(".hero-star", { x: () => W() * (0.5 - HOME.x), y: () => H() * (0.44 - HOME.y), scale: 3.4, duration: 0.56, ease: "power2.in" }, 0.04);
        tl.fromTo(".flare", { autoAlpha: 0, scale: 0.4 }, { autoAlpha: 1, scale: 1.6, duration: 0.16, ease: "power2.in" }, 0.47);
        tl.set(".scene-peak", { autoAlpha: 0 }, 0.62).set(".scene-town", { autoAlpha: 1 }, 0.62);
        tl.set(".hero-star", { x: () => W() * (STAR.x - HOME.x), y: () => H() * (STAR.y - HOME.y), scale: 0.5 }, 0.62);
        tl.to(".flare", { autoAlpha: 0, scale: 2.4, duration: 0.2 }, 0.63);
        tl.to(".hero-star", { scale: 0.85, duration: 0.3, ease: "power2.out" }, 0.66);
        // Down into the town from above.
        tl.fromTo(".scene-town img", { scale: 1.4, yPercent: -8 }, { scale: 1.08, yPercent: 0, duration: 0.5, ease: "power2.out" }, 0.62);
        tl.to(".scene-town img", { scale: 1, xPercent: -2, duration: 0.7 }, 1.12);
        // Rounded photo panels float up past the town at their own depths.
        tl.fromTo(".panel-a", { yPercent: 70, autoAlpha: 0, rotation: 4 }, { yPercent: -10, autoAlpha: 1, rotation: -2, duration: 0.5, ease: "power2.out" }, 0.72);
        tl.fromTo(".panel-b", { yPercent: 120, autoAlpha: 0, rotation: -6 }, { yPercent: 0, autoAlpha: 1, rotation: 3, duration: 0.55, ease: "power2.out" }, 0.8);
        tl.to(".panel-a", { yPercent: -80, autoAlpha: 0, duration: 0.42, ease: "power1.in" }, 1.18);
        tl.to(".panel-b", { yPercent: -120, autoAlpha: 0, duration: 0.42, ease: "power1.in" }, 1.22);
        tl.fromTo(".panel img", { yPercent: -12 }, { yPercent: 12, duration: 0.9 }, 0.72);

        // 02 -> 03: the star brightens, and the nativity opens out of its light.
        tl.to(".hero-star", { scale: 1.5, duration: 0.2, ease: "power2.out" }, 1.24);
        tl.fromTo(".scene-nativity", { autoAlpha: 1, clipPath: `circle(0% at ${STAR.x * 100}% ${STAR.y * 100}%)` }, { clipPath: `circle(150% at ${STAR.x * 100}% ${STAR.y * 100}%)`, duration: 0.55, ease: "power2.inOut" }, 1.36);
        tl.fromTo(".scene-nativity img", { scale: 1.6 }, { scale: 1.12, duration: 0.6, ease: "power2.out" }, 1.36);
        tl.to(".scene-nativity img", { scale: 1, duration: 0.5 }, 1.96);
        tl.to(".hero-star", { autoAlpha: 0, scale: 2.6, duration: 0.22 }, 1.62);
        tl.to(".scene-town img", { scale: 1.2, duration: 0.5, ease: "power1.in" }, 1.36);
        tl.fromTo(".halo-ring", { scale: 0.2, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.3, stagger: 0.06, ease: "power2.out" }, 1.82);
        tl.fromTo(".xstar-rays", { rotation: 0 }, { rotation: 140, duration: LENGTH }, 0);
      }

      copies.forEach((copy, i) => {
        if (i > 0) {
          tl.fromTo(copy, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.12 }, i - 0.28);
          if (!still) tl.fromTo(copy.querySelectorAll(".rise-word"), { yPercent: 115, rotation: 5 }, { yPercent: 0, rotation: 0, duration: 0.14, stagger: 0.02, ease: "power2.out" }, i - 0.26);
          tl.fromTo(copy.querySelectorAll(".step"), { autoAlpha: 0, y: still ? 0 : 26 }, { autoAlpha: 1, y: 0, duration: 0.09, stagger: 0.035 }, i - 0.2);
        }
        if (i < copies.length - 1) tl.to(copy, { autoAlpha: 0, y: still ? 0 : -90, duration: 0.18 }, i + 0.18);
      });
      tl.to([".hero-cards", ".scroll-cue"], { autoAlpha: 0, y: still ? 0 : 140, duration: 0.2 }, 0.06);
      tl.set({}, {}, LENGTH);

      if (!still) {
        // Leaving: the whole frame sinks back while the next section slides over it.
        gsap.timeline({ defaults: { ease: "none" }, scrollTrigger: { trigger: root.current, start: "bottom bottom", end: "bottom top", scrub: true, invalidateOnRefresh: true } })
          .fromTo(".stage", { y: 0, scale: 1, rotationX: 0, transformPerspective: 1400 }, { y: () => window.innerHeight * 0.7, scale: 0.86, rotationX: 8, duration: 1 }, 0)
          .fromTo(".stage", { opacity: 1 }, { opacity: 0.2, duration: 0.5 }, 0.5);
        // First load: the copy and cards rise in.
        // Explicit end values: in development React runs this twice, and a `from` would read a half-reverted state.
        gsap.fromTo(".hero-in", { y: 34, opacity: 0 }, { y: 0, opacity: 1, duration: 0.9, stagger: 0.08, ease: "power3.out", delay: 0.15 });
        gsap.fromTo(".chapter-hero .rise-word", { yPercent: 115, rotation: 5 }, { yPercent: 0, rotation: 0, duration: 1, stagger: 0.05, ease: "power3.out", delay: 0.2 });
        // The cards' hover transition is switched off while they rise, so CSS does not chase every frame.
        frame.classList.add("is-entering");
        gsap.fromTo(".hero-card", { y: 70, opacity: 0 }, { y: 0, opacity: 1, duration: 0.9, stagger: 0.1, delay: 0.55, ease: "power3.out", clearProps: "transform,opacity", onComplete: () => frame.classList.remove("is-entering") });
        gsap.fromTo(".hero-star", { scale: 0, rotation: -90, opacity: 0 }, { scale: 1, rotation: 0, opacity: 1, duration: 1.6, delay: 0.3, ease: "expo.out" });
        gsap.fromTo(".scene-peak img", { scale: 1.2 }, { scale: 1.04, duration: 2.4, ease: "power2.out" });
        // With a mouse, the star and the mountains lean a little towards the pointer.
        if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
          const sx = gsap.quickTo(".xstar-core", "x", { duration: 0.9, ease: "power3.out" }), sy = gsap.quickTo(".xstar-core", "y", { duration: 0.9, ease: "power3.out" });
          const hx = gsap.quickTo(".scene-peak .hold", "x", { duration: 1.2, ease: "power3.out" }), hy = gsap.quickTo(".scene-peak .hold", "y", { duration: 1.2, ease: "power3.out" });
          const move = (event: PointerEvent) => {
            if (window.scrollY > window.innerHeight) return;
            const dx = event.clientX / window.innerWidth - 0.5, dy = event.clientY / window.innerHeight - 0.5;
            sx(dx * 18); sy(dy * 18); hx(dx * -22); hy(dy * -14);
          };
          window.addEventListener("pointermove", move, { passive: true });
          return () => window.removeEventListener("pointermove", move);
        }
      }
    }, root);
    return () => ctx.revert();
  }, []);

  return (
    <section id="home" ref={root} className="story">
      <Anchor id="story" at={1} />
      <Anchor id="nativity" at={2} />
      <div className="stage">
        <div className="frame">
          <div className="scene scene-peak"><div className="hold"><Photo name="peak" priority /></div></div>
          <div className="scene scene-town"><div className="hold"><Photo name="town" /></div></div>
          <div className="scene scene-nativity"><div className="hold"><Photo name="nativity" /></div><i className="halo-ring" /><i className="halo-ring" /></div>
          <Star className="hero-star" />
          <Snow />
          <div className="flare" aria-hidden="true" />

          <div className="chapter chapter-hero">
            <p className="eyebrow hero-in">Agni Jwala Ministries <i /> Christmas Memories</p>
            <Rise as="h1" parts={["Where Every", { em: "Christmas Story" }, "Becomes", { gold: "A Memory." }]} />
            <p className="lede hero-in">Experience the beauty of Christmas, celebrate togetherness and rediscover the moments that make every celebration unforgettable.</p>
            <div className="actions hero-in">
              <a className="pill" href="#story">Explore the Story <span><ArrowUpRight size={17} /></span></a>
              <a className="ghost" href="#story"><span><ArrowDown size={17} /></span> Scroll the Story</a>
            </div>
          </div>

          <div className="chapter on-dark">
            <p className="eyebrow">Chapter 02 <i /> The Christmas Story</p>
            <Rise parts={["Under a sky full of stars, a small town", { gold: "waited." }]} />
            <p className="lede">Long ago, travellers came to Bethlehem with nowhere to rest. On that quiet night, the greatest story ever told was about to begin.</p>
            <ul className="glass-card journey-steps">
              {journey.map(({ icon: Icon, text }, i) => <li className="step" key={text}><span>{String(i + 1).padStart(2, "0")}</span><Icon size={16} /> {text}</li>)}
            </ul>
          </div>

          <div className="chapter on-dark chapter-nativity">
            <p className="eyebrow">Chapter 03 <i /> The Nativity</p>
            <Rise parts={["Unto us a", { gold: "child is born." }]} />
            <blockquote className="glass-card scripture step">
              <BookOpen size={18} />
              <p>&ldquo;For unto you is born this day in the city of David a Saviour, which is Christ the Lord.&rdquo;</p>
              <cite>Luke 2:11</cite>
            </blockquote>
          </div>

          <div className="panels" aria-hidden="true">
            <figure className="panel panel-a"><Photo name="panel-sky" small /><figcaption>A star over the hills</figcaption></figure>
            <figure className="panel panel-b"><Photo name="panel-lantern" small /><figcaption>A light in the dark</figcaption></figure>
          </div>

          <div className="hero-cards">
            <FeaturedMemoryCard />
            <ExperienceCards />
          </div>

          <div className="scroll-cue" aria-hidden="true"><i /> Scroll the Story</div>
        </div>
        <i className="notch notch-left" /><i className="notch notch-right" />
      </div>
    </section>
  );
}
