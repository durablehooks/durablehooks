/** Reserve each increase in one statement. The sum includes unsent rows:
 * concurrent jobs cannot allocate the same increase, even across timeouts. */
import {
  BillingLedger,
  Export,
  Window,
} from "@durablehooks/billing/application/BillingLedger";
import { Catalog } from "@durablehooks/billing/domain/Plan";
import {
  hourAtOrAfter,
  ledgerRange,
} from "@durablehooks/billing/domain/Subscription";
import { PeriodUsage } from "@durablehooks/billing/domain/Terms";
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Schema } from "effect";
import { UsageDatabase } from "./UsageDatabase.ts";

const totals = (workspace: string, from: number, until: number) =>
  sql`FROM usage_hourly h JOIN usage_environments e ON e.environment_id=h.environment_id WHERE e.workspace_id=${workspace} AND h.hour>=${from} AND h.hour<${until}`;
export const make = (db: UsageDatabase["Service"]): BillingLedger["Service"] =>
  BillingLedger.of({
    usage: (workspace, period) => {
      const range = ledgerRange(period);
      if (!range) return Effect.succeed(PeriodUsage.none);
      return db
        .all(
          sql`SELECT coalesce(sum(h.quantity) FILTER (WHERE h.meter='billable'),0) billable,coalesce(sum(h.quantity) FILTER (WHERE h.meter='requests_rejected'),0) requestsRejected ${totals(workspace, DateTime.toEpochMillis(range.from), DateTime.toEpochMillis(range.until))} AND h.meter IN ('billable','requests_rejected')`,
        )
        .pipe(
          Effect.flatMap((rows) =>
            Schema.decodeUnknownEffect(PeriodUsage)(rows[0]),
          ),
          failAs("BillingLedger.usage"),
        );
    },
    remember: (id, s) =>
      db
        .run(
          sql`INSERT INTO billing_periods(subscription_id,workspace_id,start,end,plan,allowance) VALUES(${s.id},${id},${s.start},${s.end},${s.plan},${Catalog.standard[s.plan].allowance}) ON CONFLICT(workspace_id,start) DO UPDATE SET end=excluded.end,plan=excluded.plan,allowance=excluded.allowance WHERE subscription_id=excluded.subscription_id AND closed IS NULL AND excluded.allowance>=billing_periods.allowance`,
        )
        .pipe(Effect.asVoid, failAs("BillingLedger.remember")),
    windows: (id, now) =>
      db
        .all(
          sql`SELECT subscription_id subscription,workspace_id workspace,start,end,plan,allowance,closed FROM billing_periods WHERE workspace_id=${id} AND end>=${now - 35 * 86400000} ORDER BY start DESC LIMIT 8`,
        )
        .pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Window))),
          failAs("BillingLedger.windows"),
        ),
    close: (p, now) => {
      // A revoked subscription can end before its scheduled renewal.
      // Its final partial hour may contain Free traffic, so leave it out.
      const end = Math.min(p.end, Math.floor(now / 3600000) * 3600000);
      return db
        .run(
          sql`UPDATE billing_periods SET end=${end},checked=${now},closed=(SELECT coalesce(sum(h.quantity),0) ${totals(p.workspace, hourAtOrAfter(p.start), hourAtOrAfter(end))} AND h.meter='billable') WHERE workspace_id=${p.workspace} AND start=${p.start} AND subscription_id=${p.subscription} AND closed IS NULL`,
        )
        .pipe(Effect.asVoid, failAs("BillingLedger.close"));
    },
    reserve: (p, now) => {
      const used = sql`(SELECT coalesce(sum(h.quantity),0) ${totals(p.workspace, hourAtOrAfter(p.start), hourAtOrAfter(p.end))} AND h.meter='billable')`;
      const day = new Date(now).toISOString().slice(0, 10);
      const prefix = p.workspace + ":billable:" + day + ":" + p.start + ":";
      return db
        .run(
          sql`INSERT OR IGNORE INTO billing_exports(id,workspace_id,start,plan,quantity)
 SELECT ${prefix}||reserved,${p.workspace},${p.start},${p.plan},chargeable-reserved FROM
 (SELECT max(0,${used}-allowance) chargeable,(SELECT coalesce(sum(quantity),0) FROM billing_exports WHERE workspace_id=${p.workspace} AND start=${p.start}) reserved FROM billing_periods WHERE workspace_id=${p.workspace} AND start=${p.start} AND end=${p.end} AND subscription_id=${p.subscription} AND plan=${p.plan}) WHERE chargeable>reserved`,
        )
        .pipe(
          Effect.andThen(
            db.run(
              sql`UPDATE billing_periods SET checked=${now},closed=CASE WHEN end<=${now - 3 * 3600000} THEN coalesce(closed,${used}) ELSE NULL END WHERE workspace_id=${p.workspace} AND start=${p.start} AND subscription_id=${p.subscription} AND end=${p.end} AND closed IS NULL`,
            ),
          ),
          Effect.asVoid,
          failAs("BillingLedger.reserve"),
        );
    },
    pending: (id, subscription) =>
      db
        .all(
          sql`SELECT e.id,e.plan,e.quantity FROM billing_exports e JOIN billing_periods p USING(workspace_id,start) WHERE e.workspace_id=${id} AND p.subscription_id=${subscription} AND e.sent IS NULL ORDER BY e.start,e.id LIMIT 50`,
        )
        .pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Export))),
          failAs("BillingLedger.pending"),
        ),
    sent: (id, now) =>
      db
        .run(
          sql`UPDATE billing_exports SET sent=${now} WHERE id=${id} AND sent IS NULL`,
        )
        .pipe(Effect.asVoid, failAs("BillingLedger.sent")),
    claimMail: (id, now) =>
      db
        .all(
          sql`INSERT INTO billing_mail(id,claimed) VALUES(${id},${now}) ON CONFLICT(id) DO UPDATE SET claimed=excluded.claimed WHERE sent IS NULL AND claimed<${now - 300000} RETURNING id`,
        )
        .pipe(
          Effect.map((r) => r.length === 1),
          failAs("BillingLedger.claimMail"),
        ),
    mailed: (id, now) =>
      db
        .run(
          sql`INSERT INTO billing_mail(id,claimed,sent) VALUES(${id},${now},${now}) ON CONFLICT(id) DO UPDATE SET sent=excluded.sent`,
        )
        .pipe(Effect.asVoid, failAs("BillingLedger.mailed")),
  });
export const layer = Layer.effect(
  BillingLedger,
  Effect.map(UsageDatabase, make),
);
