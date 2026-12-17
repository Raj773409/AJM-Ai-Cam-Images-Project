import { route } from "@/lib/server/route";
import * as q from "@/lib/server/handlers/qr";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route((app, req) => q.siteList(app, req));
export const POST = route((app, req) => q.scan(app, req));
