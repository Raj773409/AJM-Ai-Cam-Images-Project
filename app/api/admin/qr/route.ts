import { route } from "@/lib/server/route";
import * as q from "@/lib/server/handlers/qr";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route((app, req) => q.adminList(app, req));
export const POST = route((app, req) => q.adminCreate(app, req));
export const PATCH = route((app, req) => q.adminUpdate(app, req));
