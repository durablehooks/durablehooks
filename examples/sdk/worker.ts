/** Cloudflare Worker module. Bind the destination secret as a Worker secret. */
import { receive } from "./receive.ts";
export default {
  async fetch(request: Request, env: { DURABLEHOOKS_SIGNING_SECRET: string }) {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    return receive(
      request.headers,
      new Uint8Array(await request.arrayBuffer()),
      env.DURABLEHOOKS_SIGNING_SECRET,
    );
  },
};
