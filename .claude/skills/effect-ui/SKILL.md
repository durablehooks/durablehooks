---
name: effect-ui
description: >-
  Build, debug or review Durablehooks Effect UI screens, including dashboard and control plane checks with the devtools.
metadata:
  internal: "true"
---

# Effect UI screen work

Read the [web guide](../../../apps/web/AGENTS.md) and its recipe for the
surface. Consult the pinned UI example nearest the interaction. For a
static site page use the server rendering recipe and site tests.

1. Trace the route, query, messages and command outcomes. Keep filters in
   the URL, server data in the query and user choices in the Model.
   Reuse the component library, tokens and wording conventions.
2. Check loading, empty, failed and populated states with an HtmlScene.
   Exercise transitions and commands in a Story. Keep secrets redacted in
   props, messages, keys and commands.
3. For an interactive screen run the matching app or admin tests. Follow
   the [devtools instructions](../../../apps/web/AGENTS.md#the-devtools)
   and the relevant running-screen recipe. Use a dedicated signed-in
   operator stack for admin. Identify the session by its page and recent
   activity before inspecting state.
4. Perform the changed interaction and inspect the resulting query or
   command, visible outcome and keyboard access. Run the matching journey
   when a user-facing promise changes. Report the surface, interaction and
   any live checks that could not run.
