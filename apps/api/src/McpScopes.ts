/** Consent labels and tool permissions share the same closed vocabulary. */
export const scopes = {
  "webhooks:read": "Investigate webhooks and delivery summaries",
  "tests:send": "Send signed sample events",
  "tests:custom": "Send custom test bodies",
  "deliveries:replay": "Replay individual deliveries",
  "deliveries:replay-bulk": "Replay multiple deliveries",
  "connections:write": "Connect sources and destinations",
  "subscriptions:write": "Add subscriber endpoints",
  "events:publish": "Publish outgoing events",
} as const;
export type Scope = keyof typeof scopes;
