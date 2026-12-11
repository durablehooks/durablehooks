/**
 * The environment object's contract: its name, and the errors its calls
 * can fail with. The calls themselves, and the Schemas of what crosses with
 * them, are `EnvironmentRpc.ts`. Nothing here runs.
 *
 * Workers that call the object import this file, or `EnvironmentClient`,
 * which wraps it. Only the host Worker imports `EnvironmentLive`, so the
 * object's code is bundled into exactly one Worker.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  AlertsKeyUnavailable,
  WebhookUnreadable,
} from "@durablehooks/alerts/application/Cipher";
import { NothingToAlert } from "@durablehooks/alerts/application/NothingToAlert";
import { InvalidWebhookUrl } from "@durablehooks/alerts/domain/WebhookUrl";
import { AttemptNotFound } from "@durablehooks/delivery/application/AttemptNotFound";
import { DeliveryNotFound } from "@durablehooks/delivery/application/DeliveryNotFound";
import { DeliverySending } from "@durablehooks/delivery/application/DeliverySending";
import { DeliverySettled } from "@durablehooks/delivery/application/DeliverySettled";
import { EnvironmentPaused } from "@durablehooks/delivery/application/EnvironmentPaused";
import { IssueNotFound } from "@durablehooks/delivery/application/IssueNotFound";
import { RequestHeld } from "@durablehooks/delivery/application/RequestHeld";
import { RequestNotFound } from "@durablehooks/delivery/application/RequestNotFound";
import { PayloadTooLarge } from "@durablehooks/delivery/application/Requests";
import { SigningUnavailable } from "@durablehooks/delivery/application/SigningUnavailable";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { DestinationExists } from "@durablehooks/routing/application/DestinationExists";
import { DestinationNotFound } from "@durablehooks/routing/application/DestinationNotFound";
import { RoutingAhead } from "@durablehooks/routing/application/RoutingAhead";
import {
  SecretsKeyUnavailable,
  SecretUnreadable,
} from "@durablehooks/signatures/application/Cipher";
import { InvalidVerify } from "@durablehooks/signatures/application/InvalidVerify";
import { SecretNotFound } from "@durablehooks/signatures/application/SecretNotFound";
import { TestEventRefused } from "@durablehooks/signatures/application/TestEventRefused";
import { TooManySecrets } from "@durablehooks/signatures/application/TooManySecrets";
import { InvalidSecret } from "@durablehooks/signatures/domain/Pattern";
import { EnvironmentGone, type EnvironmentRpc } from "./EnvironmentRpc.ts";

/**
 * One instance per environment, named by its `EnvironmentId`. It holds that
 * environment's database, and everything that reads or writes the
 * environment's data goes through it, one call at a time.
 */
export class Environment extends Cloudflare.DurableObject<
  Environment,
  EnvironmentRpc
>()("Environment", {
  errors: [
    PayloadTooLarge,
    EnvironmentPaused,
    EnvironmentGone,
    RequestNotFound,
    DeliveryNotFound,
    AttemptNotFound,
    IssueNotFound,
    PersistenceError,
    SecretNotFound,
    TooManySecrets,
    SecretsKeyUnavailable,
    SecretUnreadable,
    DestinationNotFound,
    DestinationExists,
    RoutingAhead,
    InvalidVerify,
    InvalidSecret,
    RequestHeld,
    DeliverySending,
    DeliverySettled,
    SigningUnavailable,
    TestEventRefused,
    AlertsKeyUnavailable,
    WebhookUnreadable,
    InvalidWebhookUrl,
    NothingToAlert,
  ],
}) {}
