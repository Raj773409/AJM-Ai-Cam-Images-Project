import { route } from "@/lib/server/route";
import * as q from "@/lib/server/handlers/qr";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = route((app, req) => q.connect(app, req));
