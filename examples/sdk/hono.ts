/** Hono on Workers. Pass the unparsed request and secret binding through. */
import { Hono } from "hono";
import worker from "./worker.ts";
export const app = new Hono<{
  Bindings: { DURABLEHOOKS_SIGNING_SECRET: string };
}>();
app.post("/webhooks", (c) => worker.fetch(c.req.raw, c.env));
