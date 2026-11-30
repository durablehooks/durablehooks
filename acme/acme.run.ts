/**
 * Acme, the canary, as a stack of its own: one Worker and its ledger (a D1
 * database), deployed into a different Cloudflare account from the
 * service's, so it reaches the service only over the public internet, as
 * any customer does. `acme/README.md` says how to run it and set it up.
 *
 * The `prod` stage keeps its state in Cloudflare's state store, because CI
 * deploys it (`.github/workflows/acme.yml`) and its runners start with an
 * empty `.alchemy/`; that state also holds the signing secret. Every other
 * stage keeps it on disk and needs no account.
 *
 * The signing secret, which Acme signs its webhooks with as a provider
 * would, is made here at random and kept in the stack's state, so nobody
 * sets it and every deploy keeps it.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { Effect, Layer } from "effect";
import AcmeWorker, { signingSecretBinding } from "./src/AcmeWorker.ts";

/** The stage CI deploys. */
const productionStage = "prod";

export default Alchemy.Stack(
  "Acme",
  {
    providers: Cloudflare.providers(),
    state: Layer.unwrap(
      Effect.gen(function* () {
        const stage = yield* Alchemy.Stage;
        return stage === productionStage
          ? Cloudflare.state()
          : Alchemy.localState();
      }),
    ),
  },
  Effect.gen(function* () {
    const acme = yield* AcmeWorker;
    const signingSecret = yield* Alchemy.makeRandom("SigningSecret");
    yield* acme.bind`SigningSecret`({
      env: { [signingSecretBinding]: signingSecret },
    });
    return { url: acme.url.as<string>() };
  }),
);
