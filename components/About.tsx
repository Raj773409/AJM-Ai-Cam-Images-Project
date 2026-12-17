'use client';

import { useEffect, useRef } from "react";
import { Church, HeartHandshake, Images } from "lucide-react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import ParallaxImage from "./ParallaxImage";

const statement = "Agni Jwala Ministries gathers families every Christmas to worship, to sing and to celebrate the birth of Jesus. Every year, the moments we share become memories worth keeping.";
const pillars = [
  { icon: Church, title: "Worship", text: "We gather to give thanks for the gift of Christmas, with prayer, scripture and song." },
  { icon: HeartHandshake, title: "Togetherness", text: "Families, friends and neighbours, all welcome at the same table." },
  { icon: Images, title: "Memories", text: "We photograph the celebration so everyone can take a piece of it home." }
];

/** About: a statement that lights up word by word as you scroll, beside a photo that drifts in its frame. */
export default function About() {
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(".about-statement .w", { opacity: 0.14 }, { opacity: 1, stagger: 0.1, ease: "none", scrollTrigger: { trigger: ".about-statement", start: "top 80%", end: "bottom 45%", scrub: true } });
      gsap.fromTo(".pillar", { y: 70, autoAlpha: 0, rotationX: 18, transformPerspective: 900 }, { y: 0, autoAlpha: 1, rotationX: 0, duration: 0.9, stagger: 0.12, ease: "power3.out", scrollTrigger: { trigger: ".pillars", start: "top 85%" } });
    }, root);
    return () => ctx.revert();
  }, []);

  return (
    <section id="about" ref={root} className="about">
      <div className="about-grid">
        <div>
          <p className="eyebrow">About <i /> Agni Jwala Ministries</p>
          <p className="about-statement">{statement.split(" ").map((word, i) => <span className="w" key={i}>{word} </span>)}</p>
        </div>
        <ParallaxImage name="m-tree" className="about-photo" sizes="(max-width: 860px) 100vw, 40vw">
          <figcaption className="glass-card"><b>Christmas at AJM</b>Light, music and family.</figcaption>
        </ParallaxImage>
      </div>
      <ul className="pillars">
        {pillars.map(({ icon: Icon, title, text }) => <li className="pillar" key={title}><span><Icon size={22} /></span><h3>{title}</h3><p>{text}</p></li>)}
      </ul>
    </section>
  );
}
