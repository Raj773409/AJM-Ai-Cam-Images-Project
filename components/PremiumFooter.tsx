'use client';

import { useEffect, useRef, useState, type FormEvent } from "react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { ArrowUp, ArrowUpRight, Check, Mail, MessageCircle } from "lucide-react";
import Brand from "./Logo";
import { navItems } from "./data";
import Snow from "./Snow";

/** Contact card and footer. The form has no backend yet (Phase 1): it confirms locally. */
export default function PremiumFooter() {
  const root = useRef<HTMLElement>(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = gsap.context(() => {
      // The card swings up into place, its copy rises, and the big name climbs out of the footer line.
      gsap.fromTo(".contact-card", { scale: 0.92, rotationX: 10, transformPerspective: 1400, y: 60 }, { scale: 1, rotationX: 0, y: 0, ease: "none", scrollTrigger: { trigger: ".contact-card", start: "top bottom", end: "top 30%", scrub: true } });
      gsap.fromTo(".contact-copy > *, .contact-form", { y: 50, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.9, stagger: 0.08, ease: "power3.out", scrollTrigger: { trigger: ".contact-card", start: "top 70%" } });
      gsap.fromTo(".footer-word span", { yPercent: 70, rotation: 6, opacity: 0 }, { yPercent: 0, rotation: 0, opacity: 1, stagger: 0.04, ease: "power2.out", scrollTrigger: { trigger: ".footer-word", start: "top bottom", end: "bottom bottom", scrub: true } });
    }, root);
    return () => ctx.revert();
  }, []);

  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); setSent(true); };

  return (
    <section id="contact" ref={root} className="contact">
      <div className="contact-card">
        <Snow count={60} className="snow contact-snow" />
        <div className="contact-copy">
          <p className="eyebrow">Contact <i /> Celebrate with us</p>
          <h2>Come home for <em>Christmas.</em></h2>
          <p className="lede">Questions about the celebration, or about a photo? Send us a note and our team will get back to you.</p>
          <ul className="contact-ways">
            <li><MessageCircle size={18} /> Chat with the ministry team</li>
            <li><Mail size={18} /> We reply within two days</li>
          </ul>
        </div>
        <form className="contact-form glass-card" onSubmit={submit}>
          {sent ? (
            <div className="sent"><span><Check size={26} /></span><h3>Thank you!</h3><p>Your message is ready for our team. (Sending switches on in the next phase.)</p><button type="button" className="text-link" onClick={() => setSent(false)}>Write another</button></div>
          ) : (
            <>
              <label>Your name<input name="name" required autoComplete="name" placeholder="Full name" /></label>
              <label>Email<input name="email" type="email" required autoComplete="email" placeholder="you@example.com" /></label>
              <label>Message<textarea name="message" rows={4} required placeholder="How can we help?" /></label>
              <button className="pill" type="submit">Send message <span><ArrowUpRight size={17} /></span></button>
            </>
          )}
        </form>
      </div>

      <footer className="footer">
        <div className="footer-top">
          <Brand />
          <nav aria-label="Footer">{navItems.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}<a href="/find">Find Photos</a></nav>
          <a className="to-top" href="#home" aria-label="Back to top"><ArrowUp size={18} /></a>
        </div>
        <p className="footer-word" aria-hidden="true">{"Agni Jwala".split("").map((ch, i) => <span key={i}>{ch === " " ? " " : ch}</span>)}</p>
        <div className="footer-bottom">
          <span>© {new Date().getFullYear()} Agni Jwala Ministries</span>
          <span>Where every Christmas story becomes a memory.</span>
          <span><a href="/scenes/CREDITS.md">Photo credits</a> · <a href="/admin">Team login</a></span>
        </div>
      </footer>
    </section>
  );
}
