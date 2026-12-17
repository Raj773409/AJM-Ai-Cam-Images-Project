import { route } from "@/lib/server/route";
import * as a from "@/lib/server/handlers/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = route((app, req) => a.biometric(app, req));
