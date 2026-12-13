/** Local test data only. No form submission, persistence or network access. */
const provider = document.querySelector<HTMLSelectElement>("#provider");
const body = document.querySelector<HTMLTextAreaElement>("#payload");
const key = document.querySelector<HTMLInputElement>("#secret");
const signature = document.querySelector<HTMLInputElement>("#signature");
const label = document.querySelector('label[for="signature"]');
const result = document.getElementById("result");
const sampleBody = (github: boolean) =>
  JSON.stringify(
    github
      ? {
          ref: "refs/heads/main",
          after: crypto.randomUUID().replaceAll("-", "") + "00000000",
          repository: { full_name: "example/shop" },
        }
      : {
          id: crypto.getRandomValues(new Uint32Array(1))[0],
          currency: "USD",
          total_price: "24.00",
          financial_status: "paid",
        },
    null,
    2,
  );
const show = () => {
  document.getElementById("local-tools")?.removeAttribute("hidden");
  document.getElementById("tools-help")?.setAttribute("hidden", "");
};
const copy = document.querySelector<HTMLButtonElement>("#copy-payload");
const generate = document.querySelector<HTMLButtonElement>("#generate");
const reset = document.querySelector<HTMLButtonElement>("#clear");
if (provider && body && result && copy && generate && reset) {
  const clear = () => {
    body.value = "";
    result.textContent = "";
  };
  const sample = () => {
    body.value = sampleBody(provider.value === "github");
    result.textContent = "Sample generated.";
  };
  generate.disabled = copy.disabled = reset.disabled = false;
  generate.addEventListener("click", sample);
  provider.addEventListener("change", sample);
  reset.addEventListener("click", clear);
  window.addEventListener("pagehide", clear);
  body.addEventListener("input", () => {
    result.textContent = "";
  });
  const copyPayload = async () => {
    const payload = body.value;
    if (!payload) {
      result.textContent = "Generate or enter a payload first.";
      return;
    }
    try {
      await navigator.clipboard.writeText(payload);
      if (payload === body.value) result.textContent = "Payload copied.";
    } catch {
      result.textContent = "Select the request body and copy it manually.";
    }
  };
  copy.addEventListener("click", () => {
    void copyPayload();
  });
  sample();
  show();
} else if (provider && body && key && signature && label && result) {
  show();
  let revision = 0;
  const invalidate = () => {
    revision++;
    result.textContent = "";
  };
  const clear = () => {
    invalidate();
    key.value = body.value = signature.value = "";
  };
  const github = () => provider.value === "github";
  const calculate = async (generate: boolean) => {
    invalidate();
    const current = revision;
    if (!key.value || !body.value || (!generate && !signature.value)) {
      result.textContent = generate
        ? "Enter a body and test secret."
        : "Enter a body, test secret and signature.";
      return;
    }
    try {
      const bytes = new TextEncoder();
      const signingKey = await crypto.subtle.importKey(
        "raw",
        bytes.encode(key.value),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      if (current !== revision) return;
      const mac = new Uint8Array(
        await crypto.subtle.sign("HMAC", signingKey, bytes.encode(body.value)),
      );
      if (current !== revision) return;
      const expected = github()
        ? "sha256=" +
          Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("")
        : btoa(String.fromCharCode(...mac));
      if (generate) signature.value = expected;
      result.textContent = generate
        ? "Signature generated. Change the body and check again."
        : signature.value === expected
          ? "Signature matches this body and secret."
          : "Signature mismatch. Check the original body, header and secret.";
    } catch {
      if (current === revision)
        result.textContent =
          "Couldn’t sign this example. Open the page over HTTPS and try again.";
    }
  };
  const sample = () => {
    clear();
    key.value = "example-only";
    body.value = sampleBody(github());
    void calculate(true);
  };
  for (const field of [key, body, signature])
    field.addEventListener("input", invalidate);
  provider.addEventListener("change", () => {
    invalidate();
    label.textContent = github()
      ? "X-Hub-Signature-256"
      : "X-Shopify-Hmac-Sha256";
    signature.value = "";
  });
  window.addEventListener("pagehide", clear);
  invalidate();
  for (const [id, run] of Object.entries({
    generate: sample,
    clear,
    verify: () => calculate(false),
    sign: () => calculate(true),
  })) {
    const button = document.querySelector<HTMLButtonElement>("#" + id);
    if (button) {
      button.disabled = false;
      button.addEventListener("click", () => {
        void run();
      });
    }
  }
}
