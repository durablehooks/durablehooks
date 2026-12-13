/** Next.js App Router. Put this POST export in app/webhooks/route.ts. */
import { receive } from "./receive.ts";
export async function POST(request: Request) {
  return receive(
    request.headers,
    new Uint8Array(await request.arrayBuffer()),
    process.env.DURABLEHOOKS_SIGNING_SECRET ?? "",
  );
}
