import type { Metadata, Viewport } from "next";
import { Cormorant_Garamond, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const sans = Plus_Jakarta_Sans({ subsets: ["latin"], display: "swap", variable: "--font-sans" });
const serif = Cormorant_Garamond({ subsets: ["latin"], weight: ["500", "600", "700"], style: ["normal", "italic"], display: "swap", variable: "--font-serif" });

export const metadata: Metadata = {
  title: "AJM Christmas Memories — Agni Jwala Ministries",
  description: "Where every Christmas story becomes a memory. Relive the celebration with Agni Jwala Ministries and find your event photos.",
  openGraph: {
    title: "AJM Christmas Memories",
    description: "Experience the beauty of Christmas, celebrate togetherness and rediscover the moments that make every celebration unforgettable.",
    type: "website"
  }
};

export const viewport: Viewport = { themeColor: "#fbf7f0" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" className={`${sans.variable} ${serif.variable}`}><body>{children}</body></html>;
}
