import { route } from "@/lib/server/route";
import * as h from "@/lib/server/handlers/public";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route((app, req, p) => h.searchResults(app, req, p));
