import { route } from "@/lib/server/route";
import * as q from "@/lib/server/handlers/qr";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route((app, req) => q.status(app, req));
export const POST = route((app, req) => q.upload(app, req));
export const DELETE = route((app, req) => q.disconnect(app, req));
