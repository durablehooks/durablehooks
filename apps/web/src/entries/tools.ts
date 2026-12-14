/** Public tools stay local until the user explicitly opens the edited JSON. */
import "../tools.ts";

// This explicit handoff is the only way JSON leaves the tab. Do not submit
// the tool's other fields (in particular its secret, signature or files).
const editor = document.querySelector<HTMLTextAreaElement>("#payload");
if (editor) {
  const open = document.createElement("button");
  open.type = "button";
  open.textContent = "Open JSON in Durablehooks";
  open.className = "mt-3 text-sm font-medium text-link hover:underline";
  const hint = document.createElement("p");
  hint.className = "text-xs text-muted-foreground";
  hint.textContent =
    "Copies this JSON and event name to a private, one-hour workspace. Use test data only. Signing fields stay here.";
  editor.insertAdjacentElement("afterend", open);
  open.insertAdjacentElement("afterend", hint);
  open.onclick = () => {
    if (editor.disabled || !editor.value || editor.value.length > 8192) {
      hint.textContent =
        "Enter up to 8,192 characters of test JSON in the editor. Files cannot be imported.";
      return;
    }
    const name =
      document.querySelector<HTMLInputElement>("input[name=provider]:checked")
        ?.value ??
      document.querySelector<HTMLSelectElement>("#provider")?.value;
    if (!name) return;
    const value = document.querySelector<HTMLInputElement>(
      'input[name="event-' + name + '"]:checked',
    )?.value;
    const event = value?.startsWith(name + "/")
      ? value.slice(name.length + 1)
      : name === "github"
        ? "push"
        : name === "stripe"
          ? "payment_intent.succeeded"
          : value
            ? "orders/paid"
            : "orders/create";
    const form = document.createElement("form");
    form.method = "post";
    form.action = "/inbox/workspace?import=1";
    for (const [key, text] of Object.entries({
      provider: name,
      event,
      body: editor.value,
    })) {
      const field = document.createElement("input");
      field.type = "hidden";
      field.name = key;
      field.value = text;
      form.append(field);
    }
    document.body.append(form);
    form.submit();
  };
}
