import type { Metadata } from "next";
import FindPhotos from "@/components/FindPhotos";
import "./find.css";

export const metadata: Metadata = { title: "Find Your Photos — AJM Christmas Memories" };

export default function Page() {
  return <FindPhotos />;
}
