/**
 * One attempt, as the request's page shows it once it is chosen on the
 * timeline (docs/timeline.md, "An attempt's detail"): when and where it
 * went; the response, its status, its headers as far as they were kept and
 * its body's excerpt, or why there was none; and what we added to the
 * request's own headers, each with its value except a signature, which is
 * described (who made it, with which secret's last four) and never shown,
 * as the ⓘ beside the heading says. The headers forwarded from the request
 * are named, with a way to the Headers tab for their values, which are not
 * repeated.
 *
 * An attempt from before what it sent or its response's headers were kept
 * says so: "Not recorded for this attempt".
 *
 * A view function in the page's own messages; the words are
 * `domain/Timeline.ts`'s.
 */
import type { AttemptDetail } from "@durablehooks/delivery/application/AttemptDetail";
import type { AddedHeader } from "@durablehooks/delivery/domain/SentHeaders";
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { DateTime, Duration } from "effect";
import type { AsyncResult } from "effect/reactivity";
import { AsyncResult as Result } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Card, CardHeader, CardTitle } from "#ui/card";
import { Code, CodeBlock } from "#ui/code";
import * as Icons from "#ui/icons";
import { Key, KeyValues, Value } from "#ui/list";
import { Loading } from "#ui/state";
import { InfoTip } from "#ui/tooltip";
import * as Json from "../domain/Json.ts";
import * as Words from "../domain/Timeline.ts";
import type { Failure } from "../services/Failure.ts";
import { failureOf, Problem } from "./Parts.ts";

/** A line with a secret's last four in braces, the four set as code. */
const withLastFour = <M>(h: Html.H<M>, line: string) =>
  line
    .split(/\{([^}]*)\}/)
    .map((piece, index) =>
      index % 2 === 1 ? Code(h).key(String(index)).children(piece) : piece,
    );

/** A small heading inside the card. */
const Heading = <M>(
  h: Html.H<M>,
  options: { readonly class?: string | undefined } = {},
) =>
  h.h3.class(
    cn(
      "mb-2 text-2xs font-medium tracking-wide text-faint-foreground uppercase",
      options.class,
    ),
  );

/** A line where something was not kept. */
const NotRecorded = <M>(h: Html.H<M>) =>
  h.p
    .attr("data-slot", "not-recorded")
    .class(cn("text-xs text-muted-foreground"))
    .children("Not recorded for this attempt");

/** One header we added: its value, or a signature described. */
const added = <M>(h: Html.H<M>, header: AddedHeader) =>
  header._tag === "Shown"
    ? [
        Key(h).key(`${header.name}:name`).children(header.name),
        Value(h)
          .key(`${header.name}:value`)
          .attr("title", header.value)
          .children(header.value),
      ]
    : [
        Key(h).key(`${header.name}:name`).children(header.name),
        Value(h, {
          class: cn("font-sans text-foreground"),
        })
          .key(`${header.name}:value`)
          .attr("data-slot", "signature")
          .children(
            Words.signatureLines(header).map((line, index) =>
              h.span
                .key(String(index))
                .class(cn("flex items-start gap-1.5"))
                .children(
                  h.span
                    .class(cn("mt-0.5 text-muted-foreground"))
                    .attr("aria-hidden", "true")
                    .children(Icons.Signature(h, 12)),
                  h.span.children(withLastFour(h, line)),
                ),
            ),
          ),
      ];

/**
 * The attempt's card. `actions` sit in its head (Replay); `showHeaders` is
 * what the way to the Headers tab sends; `run`, the attempts drawn with it
 * as one bar, if it is one of them, each of which can be chosen.
 */
export const AttemptCard = <
  M,
  A extends View.Input<M, unknown> = never,
  R extends View.Input<M, unknown> = never,
>(
  h: Html.H<M>,
  options: {
    readonly found: Words.Found;
    readonly detail: AsyncResult.AsyncResult<AttemptDetail, Failure>;
    readonly showHeaders: M;
    readonly actions?: A | undefined;
    /** Others drawn with it, when it is one of a run. */
    readonly run?: R | undefined;
    /** Drawn in a narrow column (the panel beside a list): one column. */
    readonly narrow?: boolean | undefined;
  },
) => {
  const { found } = options;
  const { attempt, lane } = found;
  const total = lane.attempts;
  const where = Words.sentTo(lane, attempt);
  const ok = Words.succeeded(attempt);
  const ended = DateTime.addDuration(
    attempt.startedAt,
    Duration.millis(attempt.durationMillis),
  );

  /** One fact about the attempt, its name before it on the line. */
  const fact = <C extends View.Input<M, unknown>>(label: string, value: C) =>
    h.div
      .class(cn("flex min-w-0 gap-3.5"))
      .children(
        h.dt.class(cn("w-16 shrink-0 text-muted-foreground")).children(label),
        h.dd.class(cn("min-w-0")).children(value),
      );

  const response = (detail: AttemptDetail) => {
    const outcome = detail.attempt.outcome;
    if (outcome._tag !== "Responded") {
      return h.p
        .attr("data-slot", "no-response")
        .class(cn("text-muted-foreground"))
        .children(Words.noResponse(outcome));
    }
    const said = Json.text(outcome.bodyExcerpt);
    return [
      h.p
        .class(cn("mb-2 font-medium"))
        .attr("data-slot", "response-status")
        .children(
          h.span
            .class(cn(ok ? "text-success" : "text-destructive"))
            .children(String(outcome.status)),
          " ",
          Format.reason(outcome.status),
        ),
      outcome.headers === undefined
        ? NotRecorded(h)
        : KeyValues(h, { class: cn("-mx-4 border-y"), wrap: true })
            .attr("aria-label", "Response headers")
            .children(
              outcome.headers.headers.flatMap((header, index) => [
                Key(h).key(`${index}:name`).children(header.name),
                Value(h)
                  .key(`${index}:value`)
                  .attr("title", header.value ?? "")
                  .children(
                    header.value ??
                      h.span
                        .class(cn("font-sans text-muted-foreground"))
                        .children("Not kept"),
                  ),
              ]),
            ),
      outcome.headers?.cut === true &&
        h.p
          .class(cn("mt-1 text-xs text-muted-foreground"))
          .children("Only the first of its headers were kept."),
      outcome.bodyExcerpt.byteLength === 0
        ? h.p
            .class(cn("mt-3 text-xs text-muted-foreground"))
            .children("The response had no body.")
        : said === null
          ? h.p
              .class(cn("mt-3 text-xs text-muted-foreground"))
              .children(
                `${Format.bytes(outcome.bodyExcerpt.byteLength)} that are not text.`,
              )
          : CodeBlock(h, {
              class: cn("mt-3 max-h-60 rounded-md border bg-muted"),
            })
              .attr("data-slot", "response-body")
              .children(said),
    ];
  };

  const sent = (detail: AttemptDetail) =>
    detail.sent === null
      ? NotRecorded(h)
      : [
          KeyValues(h, { class: cn("-mx-4 border-y"), wrap: true })
            .attr("aria-label", "Headers we added")
            .children(detail.sent.added.flatMap((header) => added(h, header))),
          h.p
            .class(cn("mt-2.5 text-xs text-muted-foreground"))
            .children(
              Words.forwardedLine(detail.sent.forwarded.length),
              detail.sent.forwarded.length > 0 && [
                " ",
                h.span
                  .attr("data-slot", "forwarded")
                  .children(
                    detail.sent.forwarded.map((name, index) =>
                      h.span
                        .key(name)
                        .children(index > 0 && ", ", Code(h).children(name)),
                    ),
                  ),
                " · ",
                h.button
                  .attrs({ type: "button" })
                  .class(
                    cn(
                      "cursor-pointer text-link underline-offset-3 hover:underline",
                    ),
                  )
                  .on("click", options.showHeaders)
                  .children("View in Headers"),
              ],
            ),
        ];

  return Card(h, { class: cn("mb-4 overflow-hidden") })
    .attrs({ "data-slot": "attempt", "data-attempt": attempt.attemptId })
    .children(
      CardHeader(h, { class: cn("flex-wrap") }).children(
        CardTitle(h).children(
          `Attempt ${attempt.number} of ${total} to `,
          Code(h).children(lane.destination),
        ),
        h.span
          .class(cn("text-xs text-muted-foreground"))
          .children(
            h.span
              .class(cn(ok ? "text-success" : "text-destructive"))
              .children(Words.outcomeWord(attempt)),
            ` · ${Words.length(attempt.durationMillis)} · ${Words.clockMillis(attempt.startedAt)}`,
          ),
        h.span.class(cn("flex-1")),
        options.actions,
      ),
      options.run,
      h.div
        .class(
          cn(
            "grid grid-cols-2 max-md:grid-cols-1",
            options.narrow === true && "grid-cols-1",
          ),
        )
        .children(
          h.div.class(cn("min-w-0 p-4")).children(
            Heading(h).children("Response"),
            h.dl
              .class(cn("mb-3 flex flex-col gap-1"))
              .children(
                fact(
                  "Sent to",
                  where === null
                    ? NotRecorded(h)
                    : Code(h, { class: cn("break-all") }).children(where),
                ),
                fact("Started", Format.moment(attempt.startedAt)),
                fact("Took", Words.length(attempt.durationMillis)).attr(
                  "title",
                  `Ended ${Format.moment(ended)}`,
                ),
              ),
            Result.match(options.detail, {
              onInitial: () => Loading(h),
              onFailure: (failed) => Problem(h, failureOf(failed)),
              onSuccess: ({ value }) => response(value),
            }),
          ),
          h.div
            .class(
              cn(
                "min-w-0 border-l p-4 max-md:border-t max-md:border-l-0",
                options.narrow === true && "border-t border-l-0",
              ),
            )
            .children(
              Heading(h, { class: cn("flex items-center gap-1") }).children(
                "What we added",
                InfoTip(h, {
                  key: "signature-tip",
                  props: {
                    text: "A signature is described, never shown: shown, it would sign any body",
                    label: "About signatures",
                  },
                }),
              ),
              Result.match(options.detail, {
                onInitial: () => Loading(h),
                onFailure: (failed) => Problem(h, failureOf(failed)),
                onSuccess: ({ value }) => sent(value),
              }),
            ),
        ),
    );
};
