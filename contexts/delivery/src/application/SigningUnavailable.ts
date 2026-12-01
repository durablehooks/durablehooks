/**
 * The error for a delivery that could not be signed as it was handed out:
 * the key secrets are kept under could not be read, a secret did not
 * decrypt, or storage failed. The delivery is then not handed out at all,
 * never sent unsigned: it stays pending and unclaimed, uses up no retry,
 * and is offered again (docs/signatures.md, "What signing costs").
 *
 * Plain data, since it crosses from the environment object to its caller:
 * which delivery, and why in words that hold nothing of a secret.
 */
import { Schema } from "effect";
import { DeliveryId } from "../domain/DeliveryId.ts";

export class SigningUnavailable extends Schema.TaggedError<SigningUnavailable>()(
  "SigningUnavailable",
  {
    deliveryId: DeliveryId,
    message: Schema.String,
  },
) {}
