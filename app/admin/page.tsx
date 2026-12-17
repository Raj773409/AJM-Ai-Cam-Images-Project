import type { Metadata } from "next";
import AdminDashboard from "@/components/AdminDashboard";
import "./admin.css";
import "./phones.css";

export const metadata: Metadata = { title: "Team Dashboard — AJM Christmas Memories", robots: { index: false } };

export default function Page() {
  return <AdminDashboard />;
}
