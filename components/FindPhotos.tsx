'use client';

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Camera, Check, ChevronDown, Clock, Download, Images, Lock, ShieldCheck, Sparkles, UserRound, Zap } from "lucide-react";
import { gsap } from "gsap";
import Brand from "./Logo";
import CameraCapture from "./find/CameraCapture";
import MatchResults from "./find/MatchResults";
import GalleryBrowser from "./find/GalleryBrowser";
import SiteQr from "./SiteQr";
import { api, ApiError, postJson, type SearchStatus } from "@/lib/client/api";

type Phase = "intro" | "consent" | "camera" | "processing" | "results";
const STEPS = ["Consent", "Your photo", "Results"];
const stepOf = (p: Phase) => (p === "consent" ? 0 : p === "camera" ? 1 : p === "intro" ? -1 : 2);
const STAGES = [
  { key: "validating", label: "Processing your photo" },
  { key: "detecting", label: "Finding your face" },
  { key: "matching", label: "Searching event photos" },
  { key: "preparing", label: "Preparing your gallery" }
];

/** Phase 2 photo finder: consent → camera → on-server matching → personal gallery. Manual browsing is always available. */
export default function FindPhotos() {
  const root = useRef<HTMLElement>(null);
  const [phase, setPhase] = useState<Phase>("intro");
  const [policy, setPolicy] = useState<{ policyVersion: string; retentionHours: number } | null>(null);
  const [agree, setAgree] = useState({ use: false, age: false });
  const [minor, setMinor] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState<SearchStatus | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const poll = useRef<number | null>(null);
  const nativeCam = useRef<HTMLInputElement>(null);
  const [nativeShot, setNativeShot] = useState<File | null>(null);

  const [policyFailed, setPolicyFailed] = useState(false);
  const loadPolicy = useCallback(() => {
    setPolicyFailed(false);
    api<{ policyVersion: string; retentionHours: number }>("/api/consent").then(setPolicy, () => setPolicyFailed(true));
  }, []);
  useEffect(loadPolicy, [loadPolicy]);
  // Opened from the selfie QR code: skip the intro. Consent is still asked; its button then opens the camera.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const qr = q.get("qr");
    if (!qr && q.get("start") !== "1") return;
    if (qr) void postJson("/api/qr", { id: qr }).catch(() => {});
    window.history.replaceState(null, "", "/find");
    setPhase("consent");
  }, []);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(".fp-in", { y: 34, opacity: 0 }, { y: 0, opacity: 1, duration: 0.8, stagger: 0.07, ease: "power3.out", clearProps: "transform,opacity" });
    }, root);
    return () => ctx.revert();
  }, [phase]);
  useEffect(() => () => { if (poll.current) window.clearTimeout(poll.current); }, []);

  const go = (p: Phase) => {
    setError(null);
    setPhase(p);
    requestAnimationFrame(() => document.getElementById("fx-flow")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  const giveConsent = async () => {
    if (!policy) return;
    // Where the browser can't show a live camera (e.g. an http address on a phone), open the phone's own
    // front camera right away. This must happen inside the tap itself, before any await, or the phone blocks it.
    const live = window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
    setNativeShot(null);
    if (!live) nativeCam.current?.click();
    setBusy(true);
    setError(null);
    try {
      await postJson("/api/consent", { agree: agree.use, ageConfirmed: agree.age, policyVersion: policy.policyVersion });
      go("camera");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const watch = useCallback((id: string) => {
    const tick = async () => {
      try {
        const s = await api<SearchStatus>(`/api/search/${id}`);
        setSearch(s);
        if (s.status === "queued" || s.status === "processing") { poll.current = window.setTimeout(tick, 500); return; }
        if (s.status === "completed" || s.status === "no_match") { window.setTimeout(() => setPhase("results"), 450); return; }
        if (s.status === "no_face" || s.status === "rejected") {
          setIssues(s.issues.length ? s.issues : ["low_confidence"]);
          setPhase("camera");
          return;
        }
        setError(s.error === "interrupted" ? "The search was interrupted. Please try again." : "Something went wrong while searching. Please try again.");
        setPhase("camera");
      } catch (e) {
        setError((e as Error).message);
        setPhase("camera");
      }
    };
    void tick();
  }, []);

  const submit = async (photo: Blob) => {
    setBusy(true);
    setError(null);
    setIssues([]);
    try {
      const form = new FormData();
      form.set("selfie", photo, "selfie.jpg");
      const { id } = await api<{ id: string }>("/api/search", { method: "POST", body: form });
      setSearch({ id, status: "queued", stage: "queued", progress: 0, error: null, issues: [], matches: 0, possible: 0, queued: 0 });
      setPhase("processing");
      watch(id);
    } catch (e) {
      if (e instanceof ApiError && (e.code === "consent_required" || e.code === "policy_changed")) {
        setAgree({ use: false, age: false });
        setPhase("consent");
      }
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const step = stepOf(phase);
  const stageIndex = search ? Math.max(0, STAGES.findIndex((s) => s.key === search.stage)) : 0;
  const done = search && (search.status === "completed" || search.status === "no_match");

  return (
    <main ref={root} className="fp fx">
      <header className="fp-header">
        <Brand href="/" />
        <a className="ghost" href="/#find"><span><ArrowLeft size={17} /></span> Back to the story</a>
      </header>

      {phase === "intro" && (
        <section className="fx-hero">
          <div className="fx-hero-copy">
            <p className="eyebrow fp-in">AJM Christmas memories</p>
            <h1 className="fp-in">Find your <em>photos.</em></h1>
            <p className="lede fp-in">Take a quick selfie and our secure photo search will find the celebration photos you appear in. Only you see the results, and you can delete them any time.</p>
            {notice && <p className="fx-notice fp-in" role="status"><Check size={16} /> {notice}</p>}
            <div className="fx-actions fp-in">
              <button className="pill" onClick={() => go("consent")}><span className="lead"><Camera size={18} /></span> Start photo search <span><ArrowRight size={17} /></span></button>
              <a className="ghost" href="#gallery"><span><Images size={16} /></span> Browse the gallery</a>
            </div>
          </div>
          <div className="fx-prints fp-in" aria-hidden="true">
            <img src="/scenes/panel-lantern-900.webp" alt="" />
            <img src="/scenes/m-ornaments-900.webp" alt="" />
            <img src="/scenes/m-tree-900.webp" alt="" />
            <span className="fx-scan-ring"><Sparkles size={22} /></span>
          </div>
          <ul className="fx-features fp-in">
            <li><span><ShieldCheck size={22} /></span><b>Safe &amp; private</b>Your photo is used only to find your pictures, then deleted.</li>
            <li><span><Zap size={22} /></span><b>Fast search</b>Matches arrive in seconds, best first.</li>
            <li><span><Download size={22} /></span><b>High quality</b>Download full-size originals, one by one or all at once.</li>
          </ul>
          <SiteQr className="fp-in" />
          <a className="fx-how fp-in" href="#how"><ChevronDown size={16} /> How it works</a>
        </section>
      )}

      {phase !== "intro" && (
        <section id="fx-flow" className="fx-flow">
          <div className="fx-flow-top">
            <button className="fx-back" aria-label="Back" onClick={() => go(phase === "camera" ? "consent" : "intro")}><ArrowLeft size={18} /></button>
            <ol className="fx-steps" aria-label="Progress">
              {STEPS.map((name, i) => <li key={name} className={i === step ? "on" : i < step ? "done" : undefined} aria-current={i === step ? "step" : undefined}><span>{i < step ? <Check size={14} /> : i + 1}</span><em>{name}</em></li>)}
            </ol>
          </div>

          {error && <p className="fx-error fx-flow-error" role="alert">{error}</p>}

          {phase === "consent" && (
            <div className="fx-consent fp-in">
              <p className="eyebrow">Photo search</p>
              <h2>Before we begin</h2>
              <p className="fx-sub">To find your photos we compare your face with the faces in the celebration photos. Please read this first.</p>
              <div className="fx-consent-card">
                <span className="fx-shield"><Lock size={34} /></span>
                <div>
                  <h3>Your privacy matters</h3>
                  <ul>
                    <li><UserRound size={17} /> We use your photo only to find your event pictures. It is never used to train AI.</li>
                    <li><ShieldCheck size={17} /> Your selfie is processed on our server and deleted as soon as the search finishes. It is never saved.</li>
                    <li><Clock size={17} /> Your match list is kept for {policy?.retentionHours ?? 24} hours so you can come back to it. You can delete it sooner.</li>
                    <li><Images size={17} /> Face matching can make mistakes. You can always browse the gallery without it.</li>
                  </ul>
                  <details className="fx-details">
                    <summary>What does face matching do?</summary>
                    <p>Our server measures the shape of the face in your photo and turns it into a set of numbers (a &ldquo;face template&rdquo;). It compares that with templates made from the celebration photos and shows you the closest ones. Your template exists only during the search. Templates from event photos are stored encrypted, are never shown to anyone, and are deleted when the team removes the photos or the retention period ends.</p>
                  </details>
                </div>
              </div>
              <label className="check"><input type="checkbox" checked={agree.use} onChange={(e) => setAgree({ ...agree, use: e.target.checked })} /><span><Check size={13} /></span> I understand and agree to let AJM Ministries use my photo to search for my pictures.</label>
              <label className="check"><input type="checkbox" checked={agree.age} onChange={(e) => { setAgree({ ...agree, age: e.target.checked }); if (e.target.checked) setMinor(false); }} /><span><Check size={13} /></span> I am 18 or older.</label>
              <button className="text-link fx-minor" onClick={() => { setMinor(true); setAgree({ ...agree, age: false }); }}>I&apos;m under 18</button>
              {minor && <p className="fx-note" role="status"><ShieldCheck size={15} /> Face search isn&apos;t available for under-18s. Please ask a parent or guardian to look through the gallery with you.</p>}
              {policyFailed && <p className="fx-note" role="alert"><ShieldCheck size={15} /> Face search is unavailable right now (the server isn&apos;t responding). You can still browse the gallery. <button className="text-link" onClick={loadPolicy}>Try again</button></p>}
              <div className="fx-actions">
                <button className="pill fx-wide" disabled={!agree.use || !agree.age || busy || !policy} onClick={giveConsent}>{busy ? "One moment…" : "Continue to camera"} <span><ArrowRight size={17} /></span></button>
                <a className="ghost" href="#gallery" onClick={() => setPhase("intro")}>Browse without face search</a>
              </div>
            </div>
          )}

          <input ref={nativeCam} type="file" accept="image/*" capture="user" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) setNativeShot(f); }} />
          {phase === "camera" && <CameraCapture onSubmit={submit} serverIssues={issues} busy={busy} initialFile={nativeShot} />}

          {phase === "processing" && search && (
            <div className="fx-processing fp-in" role="status" aria-live="polite">
              <div className={`fx-orb ${done ? "is-done" : ""}`}><span>{done ? <Check size={42} /> : <Sparkles size={38} />}</span></div>
              <h2>{done ? "All done" : "Finding your photos…"}</h2>
              <p className="fx-sub">{search.queued > 0 && search.status === "queued" ? "You're next in line. This only takes a moment." : "We're comparing your photo with the celebration photos."}</p>
              <div className="fx-progress"><i><em style={{ transform: `scaleX(${(search.progress || 4) / 100})` }} /></i><b>{search.progress}%</b></div>
              <ul className="fx-stages">
                {STAGES.map((s, i) => {
                  const state = done || i < stageIndex ? "done" : i === stageIndex && search.status === "processing" ? "on" : "";
                  return <li key={s.key} className={state}><span>{state === "done" ? <Check size={13} /> : null}</span>{s.label}</li>;
                })}
              </ul>
            </div>
          )}

          {phase === "results" && search && (
            <MatchResults
              search={search}
              onRetry={() => { setIssues([]); go("camera"); }}
              onBrowse={() => { setPhase("intro"); requestAnimationFrame(() => document.getElementById("gallery")?.scrollIntoView({ behavior: "smooth" })); }}
              onDeleted={() => { setSearch(null); setNotice("Your search and match list have been deleted."); go("intro"); }}
            />
          )}
        </section>
      )}

      {(phase === "intro" || phase === "results") && (
        <section id="how" className="fx-how-it">
          <h2 className="fp-in">How it works</h2>
          <ol>
            <li><span>1</span><b>Agree</b>Read how we use your photo and give your consent.</li>
            <li><span>2</span><b>Take a selfie</b>Face the camera in good light, or choose a photo from your device.</li>
            <li><span>3</span><b>We search</b>Our server compares your face with the celebration photos. Your selfie is then deleted.</li>
            <li><span>4</span><b>Download</b>Check your matches and download them in full quality.</li>
          </ol>
        </section>
      )}

      <GalleryBrowser onFaceSearch={() => go("consent")} />
    </main>
  );
}
