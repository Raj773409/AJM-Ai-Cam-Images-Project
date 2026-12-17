import { route } from "@/lib/server/route";
import * as a from "@/lib/server/handlers/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route((app, req) => a.listPhotos(app, req));
export const POST = route((app, req) => a.uploadPhotos(app, req));
export const PATCH = route((app, req) => a.bulkPhotos(app, req));
