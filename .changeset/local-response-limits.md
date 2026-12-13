---
"durablehooks": patch
---

Correction to the 0.0.4 notes. `dh replay --response` and `dh trigger --dev --response` hide the header values dh sent and the development key as raw text, JSON-escaped and URL-encoded. Other encodings, such as base64, and anything else the handler returns can still show. Each is a new send, so the handler's side effects run again, and the answer is never stored. A failed result's `Sent headers` line names the headers dh set for the last attempt only, and does not prove they reached the handler. `dh fixtures capture` reads the existing managed request, so it needs access to that environment and the request must still be kept.
