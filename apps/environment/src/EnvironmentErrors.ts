/**
 * The errors the environment object's calls can fail with, in the order
 * Alchemy is told them. A failure crosses the boundary as plain data
 * (`{ _tag, ...fields }`), and only these are made errors again on the
 * caller's side: any other arrives as Alchemy's `RpcCallError`.
 *
 * Apart from `Environment.ts`, which names the object on Cloudflare, so a
 * test can carry a failure across as the runtime does with nothing of
 * Cloudflare loaded.
 */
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
import { AllowanceReached } from "@durablehooks/delivery/application/AllowanceReached";
import { HeldNotKept } from "@durablehooks/delivery/application/HeldNotKept";
import { IssueNotFound } from "@durablehooks/delivery/application/IssueNotFound";
import { RequestHeld } from "@durablehooks/delivery/application/RequestHeld";
import { ReplayStale } from "@durablehooks/delivery/application/ReplayStale";
import { DestinationMoved } from "@durablehooks/delivery/application/DestinationMoved";
import { RequestUnverified } from "@durablehooks/delivery/application/RequestUnverified";
import { RequestNotFound } from "@durablehooks/delivery/application/RequestNotFound";
import { PayloadTooLarge } from "@durablehooks/delivery/application/Requests";
import { SigningUnavailable } from "@durablehooks/delivery/application/SigningUnavailable";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { SourceExists } from "@durablehooks/routing/application/SourceExists";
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
import { EnvironmentGone } from "./EnvironmentRpc.ts";

export const environmentErrors = [
  PayloadTooLarge,
  EnvironmentPaused,
  AllowanceReached,
  HeldNotKept,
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
  SourceExists,
  RoutingAhead,
  InvalidVerify,
  InvalidSecret,
  RequestHeld,
  RequestUnverified,
  ReplayStale,
  DestinationMoved,
  DeliverySending,
  DeliverySettled,
  SigningUnavailable,
  TestEventRefused,
  AlertsKeyUnavailable,
  WebhookUnreadable,
  InvalidWebhookUrl,
  NothingToAlert,
] as const;
