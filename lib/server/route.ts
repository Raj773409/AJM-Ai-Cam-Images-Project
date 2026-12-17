import { getApp, type App } from "./app";
import { errorResponse } from "./http";

type Params = Record<string, string | string[] | undefined>;
type Handler = (app: App, req: Request, params: Record<string, string>) => Promise<Response>;

/** Adapts a backend handler to a Next.js route handler: shared app instance, awaited params, uniform errors. */
export function route(fn: Handler) {
  return async (req: Request, ctx?: { params?: Promise<Params> }) => {
    try {
      const app = await getApp();
      const raw = ctx?.params ? await ctx.params : {};
      const params = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v.join("/") : v ?? ""]));
      return await fn(app, req, params);
    } catch (e) {
      return errorResponse(e);
    }
  };
}
