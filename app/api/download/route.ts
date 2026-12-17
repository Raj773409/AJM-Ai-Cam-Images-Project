import { route } from "@/lib/server/route";
import * as h from "@/lib/server/handlers/public";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = route((app, req) => h.downloadZip(app, req));
