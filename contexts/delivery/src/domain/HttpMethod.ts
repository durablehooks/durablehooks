/**
 * The HTTP methods a webhook may arrive with, and so be sent on with: a
 * delivery is made with the method its request came in on.
 */
import { Schema } from "effect";

/** The HTTP methods a sender may use to deliver a webhook. */
export const HttpMethod = Schema.Literals([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
]);
export type HttpMethod = typeof HttpMethod.Type;
