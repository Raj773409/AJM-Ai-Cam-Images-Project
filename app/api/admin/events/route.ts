import { route } from "@/lib/server/route";
import * as a from "@/lib/server/handlers/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route((app, req) => a.events(app, req));
export const POST = route((app, req) => a.createEventOrAlbum(app, req));
export const PATCH = route((app, req) => a.updateAlbum(app, req));
