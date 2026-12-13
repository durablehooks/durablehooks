---
"durablehooks": patch
---

`dh attempt <delivery> <attempt>` now shows the response as text: its status, headers and body, with JSON laid out and long bodies cut. A body that is not text is described by its size. Header values that look like credentials, the user name, password and query values of the URL and a `Location` header, and characters a terminal would act on or reorder are not shown. `--json` is unchanged and keeps the body in base64.

`dh deliveries replay <delivery>` now says the replay was accepted, that the delivery is pending and which attempt comes next. It reports the earlier attempt's status, such as a 500, as the result from before the replay. It then prints the `dh deliveries get` command that shows the new result in the same environment. `dh requests replay` reads the same way. `--json` output is unchanged.
