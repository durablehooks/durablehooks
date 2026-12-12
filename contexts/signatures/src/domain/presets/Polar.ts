/** New Polar endpoints use Standard Webhooks. Older endpoints must rotate their legacy key at Polar first. */
import type { Preset } from "../Preset.ts";
import { standardWebhooks } from "./StandardWebhooks.ts";
export const polar: Preset = {
  ...standardWebhooks,
  name: "polar",
  title: "Polar",
  addressAt: "Settings, Webhooks, Add endpoint, Raw",
  secret: {
    label: "Signing secret",
    looksLike: "whsec_...",
    foundAt: "Settings, Webhooks, select your endpoint, Copy Secret",
  },
  hints: {
    NoMatch:
      "Check the endpoint and its signing secret in Polar. Use a Standard Webhooks endpoint.",
  },
};
