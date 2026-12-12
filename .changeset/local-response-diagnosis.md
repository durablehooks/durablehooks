---
"durablehooks": patch
---

Failed local results from `dh trigger --dev`, `dh replay` and `dh inspect` now say what the status most likely means and name one next command instead of repeating `dh inspect`. Each attempt lists the names of the headers it sent, never their values, in the terminal and in `dh mcp --dev`. `dh replay --response` and `dh trigger --dev --response` show the start of the handler's text answer on your terminal only. It is bounded, has terminal controls and sent values removed, and is never saved, printed with `--json` or given to agents.
