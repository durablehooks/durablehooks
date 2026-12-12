# Environment object

Read the [durable-object skill](../../.claude/skills/durable-object/SKILL.md), [alarm and socket rules](../../docs/pitfalls.md#deliveries-alarms-and-sockets) and [webhook flow](../../docs/architecture.md#how-a-webhook-moves).

Keep Cloudflare bindings in `EnvironmentLive.ts` and orchestration on the ports in `EnvironmentCore.ts`. Keep RPC contracts in `EnvironmentRpc.ts` and use `EnvironmentClient.make` from other Workers. Route every alarm request through `Alarm.ts`.

Use `bun test apps/environment` for decisions. The harness serializes calls. Cover races across awaits in `adapters/sqlite/test` (Deliveries, Signing, Reseal). Exercise real runtime boundaries with the relevant [integration file](../../docs/verification.md).
