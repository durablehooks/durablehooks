/** Call subscribe once at onboarding. Publish separately for each business event. */
import { createClient } from "durablehooks/sdk";
type Events = { "invoice.paid": { amount: number } };
export function billing(apiKey: string, environmentId: string) {
  const client = createClient<Events>({ apiKey, environmentId });
  return {
    onboard: (recipient: string, url: string) =>
      client.subscribe({ recipient, url, events: ["invoice.paid"] }),
    paid: (recipient: string, invoiceId: string, amount: number) =>
      client.publish({
        recipient,
        id: invoiceId,
        type: "invoice.paid",
        data: { amount },
      }),
  };
}
