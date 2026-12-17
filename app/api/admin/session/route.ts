import { route } from "@/lib/server/route";
import * as a from "@/lib/server/handlers/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route((app, req) => a.sessionInfo(app, req));
export const POST = route((app, req) => a.login(app, req));
export const DELETE = route((app) => a.logout(app));
