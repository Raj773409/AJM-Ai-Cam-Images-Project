import { route } from "@/lib/server/route";
import * as q from "@/lib/server/handlers/qr";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route((app, req, p) => q.faceCrop(app, req, p));
