import type { ReactNode } from "react";

/** Splits text into masked words, so a timeline can lift each `.rise-word` into view. */
export function Words({ text, className }: { text: string; className?: string }) {
  return (
    <>
      {text.split(" ").map((word, i) => (
        <span key={i} className={className}>{i > 0 && " "}<span className="rise"><span className="rise-word">{word}</span></span></span>
      ))}
    </>
  );
}

/** A heading made of plain, italic (burgundy) and gold parts, each split into masked words. */
export default function Rise({ parts, as: Tag = "h2", className }: { parts: (string | { em?: string; gold?: string })[]; as?: "h1" | "h2" | "h3"; className?: string }) {
  const out: ReactNode[] = parts.map((part, i) => {
    if (typeof part === "string") return <Words key={i} text={part} />;
    if (part.em) return <em key={i}><Words text={part.em} /></em>;
    return <strong key={i} className="gold"><Words text={part.gold!} /></strong>;
  });
  return <Tag className={className}>{out.flatMap((node, i) => (i ? [" ", node] : [node]))}</Tag>;
}
