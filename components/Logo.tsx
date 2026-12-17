import { useId } from "react";

/** The AJM mark: a flame (Agni Jwala) with a cross inside. */
export function Mark({ size = 40, className }: { size?: number; className?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg className={className} viewBox="0 0 48 56" width={size} height={(size * 56) / 48} aria-hidden="true">
      <defs>
        <linearGradient id={`f${id}`} x1="0.2" y1="1" x2="0.7" y2="0">
          <stop offset="0" stopColor="#5c0c20" />
          <stop offset=".55" stopColor="#a3222f" />
          <stop offset="1" stopColor="#e3b766" />
        </linearGradient>
        <linearGradient id={`g${id}`} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#f3c877" />
          <stop offset="1" stopColor="#fff1cf" />
        </linearGradient>
      </defs>
      <path fill={`url(#f${id})`} d="M24 1c2 9 16 15 16 32 0 12-7 21-16 21S8 45 8 33c0-8 4-13 8-17 0 6 2 9 5 11-2-9 0-18 3-26z" />
      <path fill={`url(#g${id})`} d="M22.1 24h3.8v6.6h5.6v3.6h-5.6V50h-3.8V34.2h-5.6v-3.6h5.6z" />
    </svg>
  );
}

export default function Brand({ href = "/#home", light = false }: { href?: string; light?: boolean }) {
  return (
    <a className={`brand ${light ? "is-light" : ""}`} href={href} aria-label="Agni Jwala Ministries home">
      <Mark size={34} />
      <b>AJM</b>
      <small>Agni Jwala<br />Ministries</small>
    </a>
  );
}
