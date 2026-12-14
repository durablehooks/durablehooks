---
name: durable-object
description: >-
  Use for changes or reviews of Durablehooks environment storage, claims, queues, alarm timing, relay sockets and recovery.
metadata:
  internal: "true"
---

# Environment object

Trace the operation through [the webhook flow](../../../docs/architecture.md#how-a-webhook-moves)
and [object guide](../../../apps/environment/AGENTS.md). Follow the relevant
branch of the [runtime notes](../../../docs/pitfalls.md#deliveries-alarms-and-sockets).

1. Identify the durable fact that makes a retry safe. List the rows and log
   events that must commit together. Check what a repeated call observes
   after a crash between commit, queue handoff and acknowledgement.
2. Mark each await of WebCrypto, a queue or an RPC. Decide which facts
   another call can change there. For example, signing precedes claiming.
   Check the claim still belongs to this delivery before handing it out.
   Test competing calls on the adapter with a controlled pause.
3. For a wakeup, check the earliest deadline across all askers in
   `AlarmTimes.ts`, including removal and rescheduling. Exercise a cold
   start from persisted state. For sockets cover stale attachments,
   listener identity, eviction and replay where relevant.
4. Prove decisions with the clock moved in `apps/environment/test`.
   Use the [verification map](../../../docs/verification.md) for the one
   boundary only workerd can show. State which interleavings were tested
   and what remains unverified.
