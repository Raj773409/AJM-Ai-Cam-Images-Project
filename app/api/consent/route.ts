import { route } from "@/lib/server/route";
import * as h from "@/lib/server/handlers/public";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route((app, req) => h.consentStatus(app, req));
export const POST = route((app, req) => h.grantConsent(app, req));
export const DELETE = route((app, req) => h.withdrawConsent(app, req));
