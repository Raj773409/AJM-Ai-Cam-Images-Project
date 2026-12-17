import type { Metadata } from "next";
import Contribute from "@/components/Contribute";
import "../find/find.css";
import "./contribute.css";

export const metadata: Metadata = { title: "Send event photos · AJM Christmas Memories", robots: { index: false, follow: false } };

export default function Page() {
  return <Contribute />;
}
