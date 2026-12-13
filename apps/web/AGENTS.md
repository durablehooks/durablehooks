# Web

Paths below start at the repository root. Read [browser constraints](../../docs/pitfalls.md#browser-docs-and-sessions) for CSP, analytics, sessions, live queries and build rules. See the [architecture map](../../docs/architecture.md) for screen and module ownership.

### Effect UI

- Before writing dashboard code, read `repos/ui/LLMS.md`, and the example
  nearest to what you are writing under `repos/ui/ai-docs/src/10_ui/`. The
  library changes from week to week: its docs at the pinned commit are
  right, and memory of it is not.
- A screen is a component: Schemas for its props, Model and messages, pure
  `init`, `update` and `view`. It reads through `queries` and writes
  through a `Command.Service`, and provides the Layers of both itself with
  `Component.provide`. The entry module provides only what a browser has.
- The Model holds what the person did. Fetched data stays in the query's
  result, and what narrows a list stays in the address
  (`Router.patchSearch`).
- Never put a secret in a Model or a message as a plain string: read a
  password from the form when it is submitted, as `Schema.Redacted`, and
  give a component that shows a secret `restore: false`. The same goes
  for props, Command arguments and an instance's `key`: the devtools show
  all of them, and only a `Schema.Redacted` value reaches them as a
  placeholder.
- To learn what a running screen holds, or why, ask the devtools (below),
  not the DOM, a screenshot or a `console.log`.
- The site's pages are components too, with no Model to speak of and no
  queries. The Worker renders them to HTML (`site/Render.ts`). Quickstart
  and docs use small scripts to enhance the rendered pages. A page says its title, description
  and language in `head`.

### The devtools

Effect UI's devtools record what every instance of the dashboard does: its
messages, Model, props, query results and Command runs. A person reads
them in the panel in the corner of `/app`, and an agent reads the same log
over MCP. Use them whenever you work on the dashboard. A screenshot shows
what a screen looks like; the devtools show what it holds and why.

- **Running them.** `bun run dev` builds the dashboard with them, and
  `bun run devtools` runs their server on `127.0.0.1:4774`: `effect-ui` in
  `.mcp.json`. An MCP client connects when its session starts, so start
  the server first, or reconnect after. If a person already runs one, use
  theirs: one server takes every stack's pages, each a session of its own,
  and a stack you start on other ports reports to it too.
- **Find the instance.** `list_sessions`, then `find_instances` with a CSS
  selector (`h1`, `main table`, `[data-slot=secret]`). It gives each
  match's instance number and path, never its text. Every tool takes the
  newest connected session unless given one.
- **Read its state.** `get_state` gives an instance's Model, props, and
  each query's arguments and result or failure, now or as it was at an
  entry. `list_instances` gives each one's Command runs and how they
  ended, failures first.
- **Explain it.** `list_entries`, narrowed by instance, kind, message
  `_tag` or field, gives what happened in order; `get_chain` on an entry
  gives what caused it, the Commands it issued and how each ended;
  `diff_state` what it changed. The fields beside each entry
  (`environmentId`, `requestId` and the others in
  `apps/web/src/DevTools.ts`) are the quickest way to narrow to one thing.
- **See it as it was.** `show_entry` paints the page as it was at an
  entry, for a screenshot of a state that has passed. `resume` returns to
  the live page: always resume, since a paused page takes no input.
- **Drive it.** `bun run devtools:dispatch` turns on `dispatch`, which
  sends a screen messages as if the person had acted: decoded with the
  screen's Schema first (`get_message_schema` gives an example of each),
  then run through its real `update` and Commands; `wait` lets those
  finish. Use it to reach a state the browser makes awkward, then read it
  and look at it. The Commands are real: a message that issues a key
  issues one, on whatever stack the page is on.
- **Keep the log readable.** The App's five-second clock is not recorded
  (`exclude` in `DevTools.ts`), nor is `EnvironmentPage`'s `TickedPoll`,
  the five-second poll while nothing is pushed, nor its `FinishedReading`,
  which follows every read. What the watcher says that
  matters is: `ChangedFreshness` (the socket up, lost, given up on) and
  `HeardChanges` (at most one a second), each with its `ReadAgain`. While investigating, `set_recording`
  stops more, by message, component or subtree, until the tab closes.
  Give a new identifier field one of the names in `fields` there, or add
  its name, so its value shows beside its entries.

Never put a secret where the devtools would show it in clear: see the
rule on `Schema.Redacted` above. The devtools are for development only,
and nothing of them is deployed (`DevTools.ts` says how).

### Design

One component library, one stylesheet and one set of tokens draw both the
site and the dashboard, and the linter holds every file to them.

- Build a screen from `#ui/*` first. A component there is a view function,
  `Card(h, { class })`, that returns an element to chain children on, and
  takes a `class` to adjust it. If what you need is presentational and a
  second screen could use it, add it there, in a file named for it; if it
  knows about webhooks, it belongs in `app/components/`.
- The components that have behaviour (Button, Input, Menu, Select, Tabs,
  AlertDialog) are the headless ones of `@effect/ui-kit` with a look, in
  the form [effectcn](https://www.effectcn.com) publishes them: one file
  per component, copied in and owned here. Take another from there the
  same way when a screen needs one, and check it against the pinned kit:
  a file may be ahead of or behind it. The kit's components are
  controlled: the parent's Model holds whether a menu is open. Where a
  screen has several, wrap one in a small component that keeps that to
  itself, as `ui/filter.ts` does (every filter of every list is one).
- Every list, in the dashboard and the control plane, is narrowed by the
  one filter bar, `#ui/filter-bar`: one row that wraps, with its search
  field first (`FilterSearch`, read when it is sent), then a chip per
  filter (`Filter` from `#ui/filter`, quiet at its `defaultValue` and
  filled with a × away from it; `RemovableFilter` for one only a link
  sets, as the Log's target), then what acts on the whole list
  (`FilterActions`). Every filter is a chip, never a segmented control or
  a dropdown of its own: no list has more than four, so there is no
  "+ Filter". What it narrows by stays in the address: a screen turns a
  chip's `Picked` into `Router.patchSearch` with `before: undefined` and
  `history: "push"`, so paging starts again and Back undoes it.
- Style with Tailwind classes, and write every class inside `cn(...)`:
  `h.div.class(cn("flex items-center gap-2"))`. `cn` settles conflicts, so
  a `class` option overrides a component's own classes, and it is where
  the linter reads classes from.
- A class may only name what the design has. Colours are the tokens of
  `styles/tokens.css` (`text-muted-foreground`, `bg-accent`,
  `border-destructive`): Tailwind's own palette is switched off, and a raw
  colour or an arbitrary value (`h-[52px]`) is an error outside `src/ui`.
  A new size, shadow or animation goes in the theme in `styles/main.css`
  (and a new shadow or container width in `lib/cn.ts`, so merges know it).
- Dark follows the system. Never write a colour for one mode: add a token
  with a value for each.
- A layout changes at `md` (860px) and `sm` (560px): `max-md:hidden` for
  what a narrow window can do without, `max-sm:` for one column.
- Give an element a `data-slot` when a test outside the module has to find
  it and it has no role or name to be found by.

### Words on a screen

The dashboard and the control plane read like Vercel's and Stripe's: the
items and the actions explain the screen, not sentences beside them. The
owner asked for this after finding the screens full of descriptive prose,
which made the product look generated. The house prose voice is for code,
docs and `AGENTS.md`; the screens speak in labels, and so does everything
else the service says to a person:

- `dh` speaks in short phrases, as `gh` does: a command's and a flag's
  help is a phrase (`Filter by source`, `Request ID (req_...)`), a result
  is rows of a key and a value (`VerdictFormat.row`), a hint is one line,
  and where a change was made is one line on stderr (`→ <place> at <api>`,
  `Dh.whereLine`). An error is what happened, then what to do.
- Account mail is a subject that says what it is, one line of context
  naming the address, the code or the link, when it expires, and one line
  for whoever did not ask (`RenderedMail.ts`). An alert is a title, a
  line of facts and a link to the issue (`Wording.ts` in
  `contexts/alerts`).
- The API's and ingest's refusals are what happened and what to do, a
  line each (`Invalid API key. Use another, or sign in.`).

On a screen:

- A screen's or a section's head is a title, a badge or two and its
  actions. `PageHeader`'s and `SectionHeader`'s `meta` holds facts about
  the thing (`POST /stripe`, a created date, counts), never a description
  of the screen or the feature.
- A state is a badge, a dot and a word, or a column's value, one or two
  words in the product's own terms (`Held`, `Report mode`, `Retrying`),
  never a sentence. Detail is a key/value list. An empty cell is `—`.
- Each fact is said once on a screen, and each action has one button.
- Why something is so, when worth knowing, goes in a tooltip
  (`InfoTip` or `BadgeTip` from `#ui/tooltip`), never one that repeats its
  label; how a thing works goes behind a link to `/docs`. What a person
  must know to act is never only in a tooltip.
- An empty state is what is missing and the one action that fills it. A
  done setup step is its title and a check; all done, the steps go.
- Buttons are a verb and a noun, in sentence case. A confirmation is a
  question, one line of what follows, and a button that repeats the verb.
  An error is what happened and what to do, one line each at most.
- A command to copy needs no sentence before it; a field needs a label and
  a placeholder that shows its shape, and a hint only for a limit that
  would surprise. A screen's commands from `dh` are one folded `CLI`
  disclosure (`components/CliCommands.ts`), never one under each action.

## Tests

- A dashboard screen is tested in `apps/web/test/app` with Effect UI's
  harness: an `HtmlScene` gives a view the result a query would have had
  (`s.loaded("page", ...)`) and reads what it shows, a `Story` sends
  messages and checks the Model and the commands asked for. Neither needs a
  browser or a stack. Pure helpers are tested as plain functions. Find
  things by role, name and text, never by class.
- The site is tested in `apps/web/test/site` (what the pages show, from
  the rendered documents) and `apps/web/test/worker` (how they are served:
  status, caching, headers).

## Recipes

### Add a dashboard screen

1. Give it an address in `apps/web/src/app/routes.ts`. What narrows it
   goes in the route's `search`.
2. Add a `Query` for each thing it reads, in `app/queries/`, on the typed
   client (`DashboardApi`). Map failures with `Failure.from`.
3. Write the component in `app/pages/`, in the folder its address names,
   with any command it runs, from the components of `#ui/*`. Export it
   twice: `XPageNoDeps` for tests, and `XPage` with its Layers provided.
4. Show it from `EnvironmentPage.ts` (inside an environment, and in its
   `screens` if the sidebar links to it) or `App.ts`.
5. Test what it shows and asks for in `apps/web/test/app`.
6. Check it running, as the next recipe says.

### Check a dashboard change running

The tests in `apps/web/test/app` check a screen with every query result
given by hand. This checks it against a real stack, before you push.

1. Have `bun run dev` up (or a stack of your own on other ports, if a
   person's is running in this checkout) and the devtools server running.
   Open the screen in a browser.
2. `find_instances` on what you changed, then `get_state`: the Model,
   props and query results are what the view should be drawing, and no
   query failed.
3. `list_instances`: no Command run failed or was interrupted that you did
   not mean to fail.
4. Do what a person would: click, type, submit. Then `list_entries` from
   where you started and `get_chain` on what it sent: each message did
   what it should, and nothing else ran.
5. Look at it: a screenshot, in dark as well as light if a colour changed,
   and at a phone's width if the layout did.

### Turn a dashboard bug into a test

1. Make it happen in the browser, or with `dispatch`.
2. `list_entries` for the instance gives the messages that led there, in
   order, and `get_state` at the entry where it went wrong gives the query
   results it had.
3. Write a `Story` (or an `HtmlScene`) in `apps/web/test/app` that gives
   those results and sends those messages, and says what should have
   happened. See it fail, then fix the screen.

### Add a control plane screen

As "Add a dashboard screen", in `apps/web/src/admin`:

1. Its address in `admin/routes.ts`, with what narrows it in `search`, and
   in `ScreenRoute` so the layout draws it.
2. A `Query` per read in `admin/queries/`, on `AdminClient`, failures
   mapped with `Failure.from`; give it the tag of what it reads
   (`queries/tags.ts`). A usage read is a query of its own, apart from
   the directory's, with `UsageTag` and a minute's `refetchInterval`.
3. The component in `admin/pages/`, exported as `XPageNoDeps` and `XPage`.
   A command that changes something names `LogTag` in `invalidates`, as
   every change is in the operator log, and asks first with
   `ReasonDialog`. One exception, decided by the owner: running the
   canary (`RunCanary` on the Canary screen) is logged with no reason and
   no question first, since it only sends webhooks into the canary's own
   environment and changes nothing of a tenant's. Nothing that touches a
   tenant, an account or a key is an exception. A list pages with `Pager` from `#ui/listing`, narrows
   with the filter bar (`#ui/filter-bar`: `FilterSearch` for a fragment,
   `Filter` chips for a choice), and says
   why it could not be read with `Problem`. A detail screen keeps in its
   Model only which question is open, the server's last error for it and
   what was typed to confirm one; the thing itself stays in the query's
   result. A detail screen of something operators act on shows its
   `History`, which links to the Log narrowed to it (`historyHref`).
4. Draw it from `pages/ControlPlane.ts`, in the screen switch and, if the
   sidebar links to it, in a group of `sections` (with its icon in
   `iconOf`); a screen opened from a list goes under that list's item in
   `sidebarItemOf`.
5. Test it in `apps/web/test/admin`, and add its action names to
   `domain/Actions.ts` if it makes new ones.

### Check a control plane screen running

The admin app carries no devtools. Run a stack of your own with sign-in on
and an operator (free ports and a stage of your own, as "Two
`alchemy dev` processes must not share a stage" says), with
`DURABLEHOOKS_AUTH=true` and `DURABLEHOOKS_OPERATORS` naming
`@example.test` addresses (an operator's address needs no sign-up
allowlist), make the operator's account on the API
(`POST /api/auth/sign-up/email`), and open the admin port. After changing the app, `bun run build` and reload: the
running stack does not build it again. Look at each screen in light and
dark and at a phone's width.

### Add a page to the public site

1. Put its words in `apps/web/src/site/Content.ts` and its address in
   `Links.ts`.
2. Write the component in `site/pages/`, inside `Layout`, with a `head`
   that gives its title and description.
3. Render it at its address in `site/Render.ts`.
4. Test what it shows in `apps/web/test/site`.

### Add a docs page

The docs are for people using Durablehooks, not running it: no page tells a
reader to clone the repository or explains the stack's internals. Write
only what the product does today, checked against the code.

Pages are organised by what a person is doing, not by tool, and lead with
the dashboard: where to click, what the screen shows, in its own words
(quote the labels from `apps/web/src/app`). The CLI is one way in: a page
closes with a short "From the terminal" section, and only the CLI's
reference page documents it in full. Where only the CLI can do a thing
(routing, today), say so in one sentence and send the reader to it, without
letting it take over the page.

1. Write `apps/web/content/docs/<name>.md`, starting with frontmatter:
   `title` and `description`. The title is the page's heading, so the body
   starts at `##`. Beyond Markdown, it may use `:::Callout{tone="..."}`,
   `:::Steps` and `:::CodeGroup` (see `packages/docs-kit/README.md`).
2. Add `<name>` to a group of `navigation` in `apps/web/src/site/Docs.ts`.
3. Link other pages by address (`/docs/cli#signing-in`): the build checks
   every docs link and heading, and fails with the file and line.
4. `bun run build` compiles it and its search index, and `bun test` too
   (its preload). Restart a running stack to serve it: the pages are part
   of the Worker.
