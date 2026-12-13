---
"durablehooks": patch
---

A local result no longer suggests replaying a delivery that passed: the next command is a new test, such as a bad signature or a stated duplicate, and only a failure suggests its replay, without `--response`. `dh demo` run with npx starts its next steps with installing dh.
