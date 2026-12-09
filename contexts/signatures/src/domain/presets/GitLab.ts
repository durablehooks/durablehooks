/**
 * GitLab: the webhook's secret token, as typed, in `X-Gitlab-Token`.
 * Nothing is signed, so it proves only that the sender holds the token.
 */
import type { Preset } from "../Preset.ts";

export const gitlab: Preset = {
  name: "gitlab",
  title: "GitLab",
  pattern: "token",
  settings: { header: "x-gitlab-token" },
  secret: {
    label: "Secret token",
    looksLike: "the text you typed when you made the webhook",
    foundAt:
      "the project's or group's Settings, Webhooks, your webhook, Secret token",
  },
  addressAt:
    "the project's or group's Settings, Webhooks, Add new webhook, URL",
  hints: {
    MissingHeader:
      "GitLab sends it only when the webhook has a secret token: set one in its settings.",
  },
  example: {
    from: "GitLab's documentation, Webhooks: the header carries the token as typed",
    secret: "a-gitlab-secret-token",
    at: "2025-01-01T00:00:00Z",
    headers: { "x-gitlab-token": "a-gitlab-secret-token" },
    body: '{"object_kind":"push"}',
  },
};
