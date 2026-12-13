---
"durablehooks": patch
---

A local fault test that passed no longer suggests a rebuilt `dh trigger` as its control when the send had its own `--data`, `-H` or `--seed`, or when it is read back with `dh inspect`, `dh replay` or the `dh mcp --dev` tools. A rebuilt trigger could take another branch of the handler. The note now says to run the same trigger with only `--fault` removed. An unfaulted pass on such input says to add the fault or `--repeat 2` to the same trigger, without repeating any value.

`dh inspect` no longer shows a faulted result that dh 0.0.3 saved as a pass because the handler answered 2xx as "Rejected as expected": it now shows the acceptance and `ok` is false. A failed `--repeat` is explained by the copy that failed, not by a later copy that passed. A failed local test no longer suggests `dh replay` when any attempt on that ID got a 2xx, such as a `--fault` the handler accepted or a repeat whose later copy passed, in the terminal, `--json` or the `dh mcp --dev` tools. The hint says the handler may already have acted. `dh replay` still sends it when you run it. The masked fixture warning now also catches a placeholder written with a JSON escape, and very deeply nested bodies no longer crash the check.
