/** Shared boundary for a single invoice endpoint. Verify before reading JSON. */
import { verifyWebhook, DurablehooksError } from "durablehooks/sdk";

export async function receive(
  headers: Headers,
  body: Uint8Array,
  secret: string,
) {
  if (!secret) return new Response(null, { status: 503 });
  try {
    const deliveryId = await verifyWebhook({ headers, body, secret });
    const event: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(body),
    );
    if (
      !event ||
      typeof event !== "object" ||
      !("type" in event) ||
      event.type !== "invoice.paid" ||
      !("data" in event) ||
      !event.data ||
      typeof event.data !== "object" ||
      !("amount" in event.data) ||
      typeof event.data.amount !== "number"
    )
      return new Response(null, { status: 422 });
    // In production commit the business change and deliveryId together before acknowledging.
    return Response.json({ deliveryId, amount: event.data.amount });
  } catch (error) {
    if (error instanceof DurablehooksError)
      return new Response(null, { status: 401 });
    if (error instanceof SyntaxError || error instanceof TypeError)
      return new Response(null, { status: 400 });
    throw error;
  }
}
