---
name: search
description: Keep the public site and docs findable by search engines and answer engines (Google, ChatGPT, Claude, Perplexity, coding agents), for the tasks people would use Durablehooks for, such as handling Stripe webhooks. Audits what is published against the code and against what people ask, and says what to add, edit and remove, then does what the person picks as one PR. Use as /search, optionally with a mode (audit, new, refresh PAGE, write TOPIC), only on explicit request.
disable-model-invocation: true
metadata:
  internal: "true"
---

# Search

One run is a report, then, on the person's word, one PR. Nothing is
written, removed or published before they pick from the report. The
ledger, `docs/search.md`, is what makes the next run quick: what each
page is for, what it was checked against, and when.

## Modes

The argument picks one; with none, run `audit`.

- **`audit`**: all three lists below (Add, Edit, Remove), ranked.
- **`new`**: Add only.
- **`refresh <page>`**: one page against the code and its questions.
- **`write <topic>`**: draft one page for a question the person names,
  after checking no page already answers it.

## The ledger

`docs/search.md` has a row per public page (the site's pages, every
`/docs` page, every guide):

| Page                  | Questions it answers                                                 | Facts come from                                     | Reviewed   |
| --------------------- | -------------------------------------------------------------------- | --------------------------------------------------- | ---------- |
| `/docs/guides/stripe` | handle Stripe webhooks; stripe webhook signature verification failed | `presets/Stripe.ts`, `fixtures/providers/Stripe.ts` | 2026-12-11 |

- **Questions** are what a person types or asks an agent, in their words,
  not keywords. Each question belongs to one page: two pages answering
  one question compete with each other.
- **Facts come from** names the files whose change can make the page
  wrong. A run reads `git log --since=<Reviewed> -- <those files>` to
  find drift, instead of rereading everything.
- With no ledger yet, the first run builds it from what is published,
  and says so in its report.

## 1. What is published

Read, don't guess: `apps/web/src/site/Docs.ts` (the navigation),
`apps/web/content/docs/**/*.md` (frontmatter and headings),
`apps/web/src/site/Content.ts` and `Links.ts` (the site's pages), and
the ledger.

Then read what a crawler is served. `bun run build` writes only the docs'
manifest: the pages, each page's `.md`, `llms.txt`, `llms-full.txt`,
`robots.txt` and the sitemap are rendered by the web Worker when it
runs, and the sitemap and canonical addresses only with the site's
origin. Render them as the Worker does, with the origin, as
`apps/web/test/site` does, after `bun run build`:

```bash
cd apps/web && bun -e '
import { Effect, Option } from "effect";
import * as Links from "./src/site/Links.ts";
import * as Render from "./src/site/Render.ts";
const site = await Effect.runPromise(
  Render.render(Links.defaults, Option.some("https://durablehooks.com")),
);
for (const [path, body] of [...site.texts, ...site.xml]) console.log(`== ${path}\n${body}`);
'
```

`site.pages` and `site.markdown` hold each page's HTML and Markdown by
path. Compare with the live site (`curl` its `/llms.txt`, `/sitemap.xml`,
`/robots.txt` and a page): what is deployed may be behind the branch.
The report says which of these it read, and which it could not.

## 2. Edit: what is no longer true

For each page whose sources changed since it was reviewed (and every
page, on the first run), check each claim against the code as it is now:
a label quoted from the dashboard against `apps/web/src/app`, a command
or flag against `apps/cli`, a header, algorithm or secret's place against
the preset, a payload against the fixture, a limit against its constant.
A claim the code does not support is an Edit, with the file and line that
shows it. Group related pages and keep the evidence for each correction.

Also an Edit, for answer engines:

- The first paragraph under the title does not answer the page's main
  question on its own.
- An exact string a person would paste is missing: the header name
  (`stripe-signature`), the error text a provider's library prints, a
  secret's prefix (`whsec_`).
- The title or description does not say the task in the words of the
  questions (a title over about 60 characters, a description over about
  155, is cut off in results).
- A page with no link to it from another page, or one that links to no
  next step.

## 3. Add: what people ask that nothing answers

Look in this order, and give each Add the evidence that it is asked:

1. **What the product does that no page says.** `git log main
--since=<last audit>` for features merged since; each provider in
   `contexts/signatures/src/domain/Presets.ts` and
   `packages/fixtures/src/Fixtures.ts` without a guide.
2. **What people ask.** Search (`WebSearch`) the question as a person
   would put it, and read who answers it: the provider's own docs,
   Hookdeck, Svix, ngrok's webhooks.fyi, Stack Overflow, GitHub issues.
   A question with many answers that are each partly wrong, old, or
   without working code is the best Add. Read pages that rank in a
   browser or with `web-fetch`, never from memory.
3. **What answer engines say.** Ask the question as a person would, and
   note whether the answer is right and whom it cites. A wrong or vague
   answer is an opening.
4. **Search Console, when the person gives it** (an export, or access):
   queries with impressions where our page ranks past the first page, or
   lands on the wrong page. The site carries no analytics script, by
   design ([browser constraints](../../../docs/pitfalls.md#browser-docs-and-sessions)), so this is the only
   measure of search; never propose adding a script for it.

Rank Adds by how often the task comes up, how near it is to a reason to
use Durablehooks (verifying, retrying, replaying, testing locally,
fanning out, one provider's webhooks), and how much true, specific
content the code already holds for it.

## 4. Remove: what should not be there

- A page about something the product no longer does, or never did.
- Two pages answering one question: merge into the one that ranks, and
  leave a redirect.
- A page with no question of its own, written for a keyword.
- A guide for a provider whose preset was removed.

A removed or moved page keeps its address working: a redirect in the
web Worker, never a 404 for an address someone linked.

## 5. The report

Three lists, each item one line: what, why, the evidence (a file and
line, a search, a quote), and its size (small, a page, several). Ranked
within each list. Then ask which to do. Nothing more until they answer.

## 6. Doing it

As one PR, from a branch, following [Add a docs page](../../../apps/web/AGENTS.md#add-a-docs-page), with
these for guides:

- **Where.** Guides are docs pages under `apps/web/content/docs/guides/`
  (`/docs/guides/<name>`), in a "Guides" group of `navigation` in
  `Docs.ts`. A provider's guide is named for it (`guides/stripe`); a task's
  for the task (`guides/test-webhooks-locally`).
- **Who for.** Unlike the rest of `/docs`, a guide is for someone who
  does not use Durablehooks yet. It answers the question honestly for
  anyone first, with code that works without us, then shows how
  Durablehooks does it, in one section near the end, linking to the docs
  page that covers it. A guide that is an advert is not answered, by
  search or by agents.
- **True today.** Every fact from the code, as step 2 checks. Nothing the
  product does not do, nothing about plans or prices that `PricingPage`
  does not say, nothing about a competitor but what their own pages say.
- **Code that runs.** A verifying snippet is tested against the preset's
  `example`, the provider's signed request: in `apps/web/test/site`, beside
  the test that holds the docs to `VerifySnippets.ts`. A snippet in a
  language the tests cannot run is not published.
- **No filler.** No paragraph that restates the title, no "In today's
  world", no FAQ written to fill a page. A page as long as its answer
  needs.
- **The house voice** is the docs': plain, specific, the dashboard's own
  labels quoted.

Then update the ledger: each page touched, its questions, its sources,
today's date. Verify with `bun run verify:fast` and `bun test apps/web`
(the build checks every docs link and heading), push, and read CI.

## Reply

The report (step 5), or after a PR: what changed, the ledger rows it
touched, what was verified, the PR's link.
