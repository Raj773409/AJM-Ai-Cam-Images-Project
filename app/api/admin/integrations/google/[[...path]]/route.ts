import { route } from "@/lib/server/route";
import { google } from "@/lib/server/handlers/integrations";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route(google);
export const POST = route(google);
export const PUT = route(google);
export const PATCH = route(google);
export const DELETE = route(google);
