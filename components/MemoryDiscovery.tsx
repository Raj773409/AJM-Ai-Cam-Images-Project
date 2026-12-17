'use client';

import { useEffect, useRef } from "react";
import { ArrowUpRight, CalendarHeart, Download, EyeOff, Lock, ScanFace, ShieldCheck, Trash2 } from "lucide-react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Rise from "./Words";

const steps = [
  { icon: CalendarHeart, title: "Choose your event", text: "Pick the celebration you attended." },
  { icon: ScanFace, title: "Add a selfie", text: "We match it to the event photos. Coming soon." },
  { icon: Download, title: "Download and keep", text: "Save your photos in full quality." }
];
const promises = [
  { icon: ShieldCheck, text: "Search runs only when you ask for it." },
  { icon: Lock, text: "Your selfie is used to find your photos, never shared or posted." },
  { icon: Trash2, text: "Ask us any time to remove a photo of you." }
];
const prints = ["m-family", "m-choir", "m-candles"];

/** The instant camera, drawn. Its lens ring turns and its aperture closes as you scroll; then it flashes and prints. */
function Camera() {
  return (
    <svg className="cam" viewBox="0 0 400 300" aria-hidden="true">
      <defs>
        <linearGradient id="cam-body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fffaf1" /><stop offset="1" stopColor="#eadcc5" /></linearGradient>
        <linearGradient id="cam-band" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#5c0c20" /><stop offset="1" stopColor="#8e1b31" /></linearGradient>
        <radialGradient id="cam-glass" cx=".38" cy=".34"><stop offset="0" stopColor="#5a4a63" /><stop offset=".55" stopColor="#1b1520" /><stop offset="1" stopColor="#09070b" /></radialGradient>
        <clipPath id="cam-iris"><circle r="46" /></clipPath>
        <mask id="cam-hole" maskUnits="userSpaceOnUse" x="-60" y="-60" width="120" height="120"><rect x="-60" y="-60" width="120" height="120" fill="#fff" /><circle className="cam-hole" r="44" fill="#000" /></mask>
      </defs>
      <rect x="20" y="40" width="360" height="240" rx="42" fill="url(#cam-body)" stroke="#d8c6a6" strokeWidth="2" />
      <rect x="20" y="186" width="360" height="26" fill="url(#cam-band)" />
      <rect x="132" y="262" width="136" height="10" rx="5" fill="#cbb48c" />
      <rect className="cam-flash" x="44" y="62" width="74" height="44" rx="12" fill="#fff6dc" stroke="#d8c6a6" strokeWidth="2" />
      <rect x="292" y="66" width="56" height="34" rx="10" fill="#1c1a1f" />
      <rect x="300" y="72" width="40" height="22" rx="6" fill="#3d3443" />
      <circle className="cam-button" cx="330" cy="34" r="14" fill="#8e1b31" />
      <rect x="310" y="34" width="40" height="8" fill="url(#cam-body)" />
      <g transform="translate(200 150)">
        <circle r="96" fill="#efe3cf" stroke="#d8c6a6" strokeWidth="2" />
        <g className="cam-ring">
          <circle r="84" fill="#1c1a1f" />
          {Array.from({ length: 36 }, (_, i) => <line key={i} x1="0" y1="-84" x2="0" y2={i % 3 ? -78 : -73} stroke="#d4b46e" strokeWidth="2" transform={`rotate(${i * 10})`} />)}
        </g>
        <circle r="64" fill="#2a2330" stroke="#c9a86a" strokeWidth="3" />
        <circle r="50" fill="url(#cam-glass)" />
        <g clipPath="url(#cam-iris)" mask="url(#cam-hole)">
          <circle r="50" fill="#3a2f40" />
          <g className="cam-blades">
            {Array.from({ length: 6 }, (_, i) => <path key={i} d="M0 0Q26-24 8-52" fill="none" stroke="#6a5872" strokeWidth="1.6" transform={`rotate(${i * 60})`} />)}
          </g>
        </g>
        <circle cx="-16" cy="-18" r="10" fill="#fff" opacity=".35" />
        <circle cx="-4" cy="-6" r="4" fill="#fff" opacity=".5" />
      </g>
    </svg>
  );
}

/** Chapter 06: an introduction to finding your own photos, with the consent promises up front. */
export default function MemoryDiscovery() {
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const ctx = gsap.context(() => {
      if (still) return;
      const tl = gsap.timeline({ defaults: { ease: "none" }, scrollTrigger: { trigger: ".disc-visual", start: "top 85%", end: "bottom 35%", scrub: 0.6 } });
      tl.fromTo(".cam", { y: 80, rotation: -8, scale: 0.86 }, { y: 0, rotation: 0, scale: 1, duration: 0.35, ease: "power2.out" }, 0);
      tl.fromTo(".cam-ring", { rotation: -120, transformOrigin: "50% 50%" }, { rotation: 60, duration: 0.6 }, 0);
      // The aperture closes down to a pinhole, snaps open with the flash, then settles.
      tl.fromTo(".cam-hole", { attr: { r: 44 } }, { attr: { r: 9 }, duration: 0.3, ease: "power2.inOut" }, 0.2);
      tl.fromTo(".cam-blades", { rotation: 0, transformOrigin: "50% 50%" }, { rotation: 60, duration: 0.3, ease: "power2.inOut" }, 0.2);
      tl.to(".cam-hole", { attr: { r: 40 }, duration: 0.08, ease: "power3.out" }, 0.5);
      tl.to(".cam-blades", { rotation: 0, duration: 0.08 }, 0.5);
      tl.fromTo(".cam-button", { y: 0 }, { y: 5, duration: 0.04, yoyo: true, repeat: 1 }, 0.46);
      tl.fromTo(".disc-flash", { autoAlpha: 0, scale: 0.3 }, { autoAlpha: 1, scale: 1.4, duration: 0.05 }, 0.5).to(".disc-flash", { autoAlpha: 0, scale: 2, duration: 0.14 }, 0.55);
      gsap.utils.toArray<HTMLElement>(".print").forEach((print, i) => {
        tl.fromTo(print, { yPercent: 60, xPercent: 0, rotation: 0, autoAlpha: 0, scale: 0.6 }, { yPercent: -20 - i * 6, xPercent: (i - 1) * 105, rotation: (i - 1) * 9, autoAlpha: 1, scale: 1, duration: 0.3, ease: "back.out(1.4)" }, 0.56 + i * 0.05);
        tl.fromTo(print.querySelector("img"), { filter: "brightness(2.4) saturate(0)" }, { filter: "brightness(1) saturate(1)", duration: 0.3 }, 0.62 + i * 0.05);
      });
      gsap.fromTo(".disc-copy .rise-word", { yPercent: 115, rotation: 5 }, { yPercent: 0, rotation: 0, duration: 1, stagger: 0.04, ease: "power3.out", scrollTrigger: { trigger: ".disc-copy", start: "top 75%" } });
      gsap.fromTo(".disc-step, .consent", { y: 40, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.8, stagger: 0.1, ease: "power3.out", scrollTrigger: { trigger: ".disc-steps", start: "top 85%" } });
    }, root);
    return () => ctx.revert();
  }, []);

  return (
    <section id="find" ref={root} className="discover">
      <div className="disc-inner">
        <div className="disc-visual">
          <i className="disc-glow" />
          <div className="prints" aria-hidden="true">
            {prints.map((name) => <figure className="print" key={name}><img src={`/scenes/${name}-900.webp`} alt="" loading="lazy" decoding="async" /></figure>)}
          </div>
          <Camera />
          <i className="disc-flash" aria-hidden="true" />
          <span className="disc-badge glass-card"><ScanFace size={18} /> Selfie search, coming soon</span>
        </div>

        <div className="disc-copy">
          <p className="eyebrow">Chapter 06 <i /> Find Your Photos</p>
          <Rise parts={["Find yourself", "in the", { em: "story." }]} />
          <p className="lede">Our photographers capture the whole celebration. Soon you will be able to find every photo you appear in and download them to keep.</p>
          <ol className="disc-steps">
            {steps.map(({ icon: Icon, title, text }, i) => <li className="disc-step" key={title}><span className="disc-n">{i + 1}</span><Icon size={20} /><p><b>{title}</b>{text}</p></li>)}
          </ol>
          <div className="consent">
            <p className="consent-head"><EyeOff size={16} /> Your privacy comes first</p>
            <ul>{promises.map(({ icon: Icon, text }) => <li key={text}><Icon size={15} /> {text}</li>)}</ul>
          </div>
          <div className="actions">
            <a className="pill" href="/find">Find My Photos <span><ArrowUpRight size={17} /></span></a>
            <a className="text-link" href="#memories">Browse memories first</a>
          </div>
        </div>
      </div>
    </section>
  );
}
