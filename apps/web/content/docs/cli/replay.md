---
title: Replay and cancellation
description: Replaying with the Durablehooks CLI.
---

```bash
dh deliveries replay dlv_01...          # one delivery, whatever became of it
dh deliveries replay --failed           # every failed delivery
dh deliveries replay --failed --destination app --since 24h
dh deliveries cancel dlv_01...          # stop automatic attempts until you replay it
dh requests replay req_01...            # to every destination its source goes to now
dh requests replay req_01... --destination app
```

A replay is another attempt of the same delivery. See
[Deliveries](/docs/deliveries#replay). A held webhook is refused: it is
checked again with `dh requests verify` instead. `dh deliveries cancel`
refuses a delivery being sent at that moment, and one that is no longer
pending: see [Deliveries](/docs/deliveries#cancel).
