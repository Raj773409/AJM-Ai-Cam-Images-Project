import { route } from "@/lib/server/route";
import * as h from "@/lib/server/handlers/public";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route((app, req, p) => h.searchStatus(app, req, p));
export const DELETE = route((app, req, p) => h.deleteSearch(app, req, p));
