'use client';

import { useMemo } from "react";
import qrcode from "qrcode-generator";

/** A crisp, scalable QR code (SVG). Error correction "M" survives a logo-free print or a phone screen photo. */
export default function QrCode({ value, size = 220, label, className = "" }: { value: string; size?: number; label?: string; className?: string }) {
  const { path, n } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value, "Byte");
    qr.make();
    const count = qr.getModuleCount();
    let d = "";
    for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { path: d, n: count + 8 };
  }, [value]);
  return (
    <svg className={`qr ${className}`} width={size} height={size} viewBox={`0 0 ${n} ${n}`} role="img" aria-label={label ?? "QR code"} shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#fff" />
      <path d={path} fill="#1d0f12" />
    </svg>
  );
}

/** Downloads a QR code as a PNG (for printing on posters and table cards). */
export async function downloadQrPng(value: string, title: string, fileName: string) {
  const qr = qrcode(0, "M");
  qr.addData(value, "Byte");
  qr.make();
  const count = qr.getModuleCount();
  const cell = Math.max(8, Math.floor(1000 / (count + 8)));
  const side = (count + 8) * cell;
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side + 120;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#1d0f12";
  for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) if (qr.isDark(r, c)) ctx.fillRect((c + 4) * cell, (r + 4) * cell, cell, cell);
  ctx.font = "600 44px Georgia, serif";
  ctx.textAlign = "center";
  ctx.fillText(title.slice(0, 40), side / 2, side + 70);
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
  if (!blob) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
