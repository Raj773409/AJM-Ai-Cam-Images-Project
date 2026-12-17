'use client';

import { useEffect, useState } from "react";
import { Camera, ScanFace } from "lucide-react";
import { api } from "@/lib/client/api";
import QrCode from "./QrCode";
import "./site-qr.css";

type SiteLink = { id: string; kind: "selfie" | "upload"; label: string; url: string };

/**
 * QR codes the team chose to show on the website (e.g. on a big screen at the event). Renders nothing
 * when there are none. On a phone the code is replaced by a button, since you can't scan your own screen.
 */
export default function SiteQr({ className = "" }: { className?: string }) {
  const [links, setLinks] = useState<SiteLink[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => api<{ links: SiteLink[] }>("/api/qr").then((r) => {
      if (!alive) return;
      setLinks((old) => {
        // The page height changed: let scroll animations measure again.
        if (old.length !== r.links.length) window.setTimeout(() => window.dispatchEvent(new Event("resize")), 50);
        return r.links;
      });
    }, () => {});
    void load();
    const t = window.setInterval(load, 60_000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);
  if (!links.length) return null;
  return (
    <section className={`site-qr ${className}`} aria-label="Scan with your phone">
      {links.map((l) => (
        <div key={l.id} className="site-qr-card">
          <QrCode value={l.url} size={168} label={`QR code: ${l.label}`} />
          <div>
            <p className="site-qr-kind">{l.kind === "selfie" ? <><ScanFace size={15} /> Scan to find your photos</> : <><Camera size={15} /> Scan to send your event photos</>}</p>
            <b>{l.label}</b>
            <a className="site-qr-open" href={l.url}>{l.kind === "selfie" ? "Open on this phone" : "Send photos from this phone"}</a>
          </div>
        </div>
      ))}
    </section>
  );
}
