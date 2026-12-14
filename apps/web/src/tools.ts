/** Only an explicit workspace handoff submits the edited test event. Ignore in-flight work after an edit or navigation. */
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { DateTime, Effect, Option, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { toolClipboard } from "./ToolClipboard.ts";
import { exampleTask } from "./site/ToolAgentTask.ts";
import { enableDownloads } from "./BodyDownload.ts";
import { cryptoLayer, inspect } from "./site/SignatureCheck.ts";
import { examples, providers, providerNames } from "./site/ToolEvents.ts";

const checked = (name: string) =>
  document.querySelector<HTMLInputElement>('input[name="' + name + '"]:checked')
    ?.value;
const selected = () => {
  const provider = checked("provider");
  return providerNames.find((name) => name === provider)!;
};
const choice = () => {
  const event = checked("event-" + selected());
  return examples.find((example) => example.value === event)!;
};
const scenario = () => checked("scenario") ?? "valid";
const body = document.querySelector<HTMLTextAreaElement>("#payload")!;
const key = document.querySelector<HTMLInputElement>("#secret")!;
const signature = document.querySelector<HTMLInputElement>("#signature")!;
const arrival = document.querySelector<HTMLInputElement>("#arrival")!;
const original = document.querySelector<HTMLInputElement>("#original")!;
const result = document.getElementById("result")!;
const file = () => original.files?.item(0);
const arrivalTime = Schema.decodeUnknownOption(
  Schema.String.check(
    Schema.isPattern(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/,
    ),
  ).pipe(Schema.decodeTo(Schema.DateTimeUtcFromString)),
);
const expiredCase = document.querySelector<HTMLInputElement>(
  'input[value="expired"]',
);
const recheck = document.getElementById("recheck");
// Switching examples may refresh a fixture, but must never overwrite someone's own request.
let edited = false;
let revision = 0;

const invalidate = () => {
  revision++;
  if (recheck) recheck.hidden = true;
  result.textContent = "Ready to check";
  for (const name of ["header", "signature", "timestamp"])
    document.getElementById(name + "-row")!.hidden = true;
};
const useFile = () => {
  invalidate();
  body.disabled = Boolean(file());
  for (const id of ["change", "copy-payload"])
    document.querySelector<HTMLButtonElement>("#" + id)!.disabled =
      body.disabled;
  document.getElementById("use-text")!.hidden = !body.disabled;
  document.querySelector<HTMLElement>("[data-export]")!.hidden = body.disabled;
  body.hidden = body.disabled;
  document
    .querySelector('label[for="payload"]')!
    .toggleAttribute("hidden", body.disabled);
  const summary = original.closest("details")!.querySelector("summary")!;
  summary.textContent = body.disabled
    ? "Using the selected file"
    : "Check a file instead";
};
const useText = () => {
  original.value = "";
  useFile();
};
const clear = () => {
  edited = false;
  useText();
  key.value = body.value = signature.value = arrival.value = "";
};
const row = (name: string, text: string, passed: boolean) => {
  const value = document.getElementById(name + "-outcome")!;
  value.textContent = text;
  value.dataset.passed = String(passed);
  document.getElementById(name + "-row")!.hidden = false;
};
const calculate = async (mode: "verify" | "sign" | "sample") => {
  const generate = mode !== "verify";
  const expired = mode === "sample" && scenario() === "expired";
  const changed = mode === "sample" && scenario() === "changed";
  invalidate();
  const current = revision;
  const source = file();
  if (
    !key.value ||
    (!body.value && !source) ||
    (!generate && !signature.value)
  ) {
    result.textContent = generate
      ? "Enter a body and test secret."
      : "Enter a body, test secret and signature.";
    return;
  }
  if ((source?.size ?? body.value.length) > 1048576) {
    result.textContent = "Choose a body up to 1 MiB.";
    return;
  }
  const at = Effect.runSync(DateTime.now);
  const arrived =
    !generate && selected() === "stripe" && arrival.value
      ? arrivalTime(arrival.value)
      : Option.some(at);
  if (Option.isNone(arrived)) {
    result.textContent = "Enter an ISO arrival time including the time zone.";
    return;
  }
  try {
    const bytes = source
      ? new Uint8Array(await source.arrayBuffer())
      : new TextEncoder().encode(body.value);
    if (revision !== current) return;
    if (bytes.byteLength > 1048576) {
      result.textContent = "Choose a body up to 1 MiB.";
      return;
    }
    const input = {
      provider: selected(),
      secret: SigningSecret.make(key.value),
      body: bytes,
      header: signature.value,
      at: arrived.value,
      generate,
    };
    const run = (args: typeof input) =>
      Effect.runPromise(inspect(args).pipe(Effect.provide(cryptoLayer)));
    const signed = await run(
      expired
        ? { ...input, at: DateTime.subtract(at, { minutes: 12 }) }
        : input,
    );
    if (revision !== current) return;
    if (generate) {
      signature.value = signed.header;
      arrival.value = "";
    }
    // Only alter the sample after signing. Never show a passing result for the original bytes.
    if (changed) body.value += " ";
    const check =
      expired || changed
        ? await run({
            ...input,
            generate: false,
            header: signed.header,
            body: changed ? new TextEncoder().encode(body.value) : bytes,
          })
        : signed;
    if (revision !== current) return;
    if (expired && recheck && check.timestamp) {
      recheck.hidden = false;
      recheck.dataset.arrival = check.timestamp.signedAt;
    }
    const count = check.signatures;
    row(
      "header",
      check.matched === undefined
        ? "Invalid"
        : count && count > 1
          ? count + " signatures"
          : "Parsed",
      check.matched !== undefined,
    );
    if (check.matched !== undefined)
      row("signature", check.matched ? "Matches" : "Mismatch", check.matched);
    const stamp = check.timestamp;
    if (stamp) {
      const age = stamp.differenceSeconds;
      row(
        "timestamp",
        age === 0
          ? "Same second"
          : Math.abs(age) + " s " + (age < 0 ? "ahead" : "old"),
        stamp.passed,
      );
    }
    result.textContent = check.verified
      ? (generate ? "Signature generated. " : "") +
        "Signature matches this body and secret." +
        (selected() === "stripe" && arrival.value
          ? " Checked at the supplied arrival time."
          : "")
      : stamp && !stamp.passed
        ? (check.matched ? "Signature matches. " : "Signature mismatch. ") +
          (stamp.differenceSeconds < 0
            ? "Timestamp is in the future."
            : "Timestamp expired.") +
          " Limit ±" +
          stamp.toleranceSeconds +
          " seconds. For a saved event, enter its original arrival time."
        : check.matched === false
          ? changed
            ? "Signature mismatch. One space was added after signing."
            : "Signature mismatch. Check the original body and endpoint secret."
          : check.problem;
  } catch {
    if (current === revision)
      result.textContent =
        "Couldn’t check this request. Check the file and test secret, then try again over HTTPS.";
  }
};
const readJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);
const sample = async () => {
  clear();
  updateTask?.(exampleTask(choice().value, scenario()));
  const current = revision;
  try {
    const event = await Effect.runPromise(
      Fixtures.build(choice().fixture).pipe(
        Effect.provide(SecureRandom.layerWebCrypto),
      ),
    );
    if (current !== revision) return;
    body.value = JSON.stringify(readJson(event.body), null, 2);
    key.value = selected() === "stripe" ? "whsec_example_only" : "example-only";
    await calculate("sample");
  } catch {
    if (current === revision)
      result.textContent = "Couldn’t generate a sample. Try again over HTTPS.";
  }
};
const updateTask = toolClipboard();
const select = () => {
  for (const group of document.querySelectorAll<HTMLElement>("[data-events]"))
    group.hidden = group.dataset.events !== selected();
  document.querySelector('label[for="signature"]')!.textContent =
    providers[selected()].header;
  document.getElementById("time-fields")!.hidden =
    selected() !== "stripe" || !expiredCase;
  if (expiredCase) {
    expiredCase.closest("label")!.hidden = selected() !== "stripe";
    if (selected() !== "stripe" && expiredCase.checked)
      document.querySelector<HTMLInputElement>(
        'input[value="valid"]',
      )!.checked = true;
  }
  if (edited) {
    updateTask?.(exampleTask(choice().value, scenario()));
    invalidate();
    result.textContent =
      "Inputs preserved. Check this request or generate a new sample.";
  } else void sample();
};
for (const field of [body, key, signature, arrival])
  field.addEventListener("input", () => {
    edited = true;
    invalidate();
  });
for (const input of document.querySelectorAll<HTMLInputElement>(
  '#local-tools input[type="radio"]',
)) {
  input.addEventListener("change", select);
}
original.addEventListener("change", () => {
  edited = true;
  useFile();
});
window.addEventListener("pagehide", clear);
enableDownloads();
for (const [id, run] of Object.entries({
  generate: () => sample(),
  workspace: () => {
    if (file() || body.disabled || !body.value || body.value.length > 8192) {
      result.textContent =
        "Enter up to 8,192 characters of test JSON. Files stay here.";
      return;
    }
    const form = document.createElement("form");
    form.method = "post";
    form.action = "/inbox/workspace?import=1";
    for (const [name, value] of Object.entries({
      provider: selected(),
      event: choice().fixture.event,
      body: body.value,
    })) {
      const field = document.createElement("input");
      field.type = "hidden";
      field.name = name;
      field.value = value;
      form.append(field);
    }
    document.body.append(form);
    form.submit();
  },
  recheck: () => {
    arrival.value = recheck?.dataset.arrival ?? "";
    return calculate("verify");
  },
  "copy-header": async () => {
    if (!signature.value) {
      result.textContent = "Generate a signature first.";
      return;
    }
    const current = revision;
    try {
      await navigator.clipboard.writeText(signature.value);
      if (current === revision) result.textContent = "Signature copied.";
    } catch {
      if (current === revision)
        result.textContent = "Select the signature and copy it manually.";
    }
  },
  change: () => {
    edited = true;
    body.value += " ";
    const changed = document.querySelector<HTMLInputElement>(
      'input[name="scenario"][value="changed"]',
    );
    if (changed) changed.checked = true;
    updateTask?.(exampleTask(choice().value, "changed"));
    return calculate("verify");
  },
  "use-text": useText,
  "copy-payload": async () => {
    const current = revision;
    if (!body.value) {
      result.textContent = "Generate or enter a payload first.";
      return;
    }
    try {
      await navigator.clipboard.writeText(body.value);
      if (current === revision) result.textContent = "Payload copied.";
    } catch {
      if (current === revision)
        result.textContent = "Select the request body and copy it manually.";
    }
  },
  verify: () => calculate("verify"),
  sign: () => calculate("sign"),
  clear,
})) {
  const button = document.querySelector<HTMLButtonElement>("#" + id);
  if (!button) continue;
  button.disabled = false;
  button.addEventListener("click", () => {
    void run();
  });
}
const preset = examples.find((event) => event.value === location.hash.slice(1));
if (preset) {
  document.querySelector<HTMLInputElement>(
    'input[name="provider"][value="' + preset.provider + '"]',
  )!.checked = true;
  document.querySelector<HTMLInputElement>(
    'input[name="event-' + preset.provider + '"][value="' + preset.value + '"]',
  )!.checked = true;
}
select();
document.getElementById("local-tools")!.hidden = false;
document.getElementById("tools-help")!.hidden = true;
