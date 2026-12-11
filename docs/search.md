# Search

The ledger of the `search` skill (`.claude/skills/search/SKILL.md`): a
row per public page, the questions it answers in a person's own words,
the files whose change can make it wrong, and when it was last checked
against them. A run reads `git log --since=<Reviewed> -- <Facts come from>`
for each row to find what may have drifted. Each question belongs to one
page.

## Pages

| Page                         | Questions it answers                                                                                       | Facts come from                                                                                                                                    | Reviewed   |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `/`                          | open-source webhook infrastructure on Cloudflare; Hookdeck alternative; receive and send webhooks reliably | `apps/web/src/site/Content.ts`, `contexts/signatures/src/domain/Presets.ts`                                                                        | 2026-12-11 |
| `/pricing`                   | how much does Durablehooks cost                                                                            | `apps/web/src/site/Content.ts`                                                                                                                     | 2026-12-11 |
| `/docs`                      | what is Durablehooks; what are sources, destinations and deliveries                                        | `apps/web/src/app/routes.ts`, `apps/cli/src`                                                                                                       | 2026-12-11 |
| `/docs/quickstart`           | how to get started with Durablehooks                                                                       | `apps/web/src/app/pages/setup`, `apps/web/src/app/domain/Setup.ts`, `apps/web/src/app/components/ConnectForm.ts`                                   | 2026-12-11 |
| `/docs/receiving`            | what address do I give a provider; what does the provider get back                                         | `apps/ingest/src`, `contexts/delivery/src/application/Requests.ts`                                                                                 | 2026-12-11 |
| `/docs/routing`              | send one webhook to several apps; fan out webhooks; add a destination                                      | `contexts/routing/src/domain`, `apps/web/src/app/pages/connections`                                                                                | 2026-12-11 |
| `/docs/verifying-signatures` | verify webhook signatures before they reach my app; hold webhooks that fail verification                   | `contexts/signatures/src/domain`, `apps/web/src/app/pages/sources`, `apps/web/src/app/domain/Verdict.ts`                                           | 2026-12-11 |
| `/docs/deliveries`           | how are failed webhooks retried; replay a webhook; edit and resend a webhook                               | `contexts/delivery/src/domain/RetrySchedule.ts`, `contexts/delivery/src/domain/RetryAfter.ts`, `apps/web/src/app/pages/requests`                   | 2026-12-11 |
| `/docs/issues`               | get alerted when webhook deliveries fail                                                                   | `contexts/delivery/src/domain`, `contexts/alerts/src`, `apps/web/src/app/pages/issues`                                                             | 2026-12-11 |
| `/docs/signed-deliveries`    | verify a webhook came from Durablehooks                                                                    | `contexts/signatures/src/domain/OurSignature.ts`, `contexts/signatures/src/domain/DeliveryHeaders.ts`, `apps/web/src/app/domain/VerifySnippets.ts` | 2026-12-11 |
| `/docs/inspecting`           | see what a webhook contained; search webhook payloads; why did a webhook fail                              | `apps/web/src/app/pages/requests`, `apps/web/src/app/pages/overview`, `contexts/delivery/src/domain/SearchQuery.ts`                                | 2026-12-11 |
| `/docs/environments`         | separate staging and production webhooks; invite a teammate                                                | `contexts/tenancy/src`, `apps/web/src/app/pages/settings`                                                                                          | 2026-12-11 |
| `/docs/local-development`    | receive webhooks on localhost                                                                              | `apps/cli/src`, `apps/web/src/app/domain/Local.ts`                                                                                                 | 2026-12-11 |
| `/docs/api-keys`             | use Durablehooks from CI                                                                                   | `contexts/tenancy/src/application/Access.ts`, `apps/cli/src`                                                                                       | 2026-12-11 |
| `/docs/cli`                  | dh command reference                                                                                       | `apps/cli/src`                                                                                                                                     | 2026-12-11 |
| `/docs/config-file`          | durablehooks.config.ts reference                                                                           | `contexts/routing/src/domain/RoutingDefinition.ts`, `apps/cli/src/config.ts`                                                                       | 2026-12-11 |

## Audits

| Date       | Mode  | Notes                                                                                                                                                                                                                                                                                        |
| ---------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-11 | audit | First run: ledger built from what was published; the site was in no search index. Fixed every page the code contradicted, took unbuilt features off the home page, added `.md` pages, `/llms.txt`, `/llms-full.txt`, canonical and Open Graph tags. Next: the provider guides, Stripe first. |
