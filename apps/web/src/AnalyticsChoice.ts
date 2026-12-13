/** Optional measurement across the hosted site and dashboard. A refusal
 * stores only the preference. Storage disabled or unavailable means off. */
import { cn } from "#lib/cn";
// Version the grant, keeping one storage key so a decline in an older
// tab or during a rollback immediately revokes the current grant too.
const key = "durablehooks.analytics.v1";
const grantPrefix = "v2:";

// A previous refusal still applies. A grant for feature usage alone
// requires a new choice before sending a referral or reusing an ID.
export const analyticsChoice = (read: (name: string) => string | null) => {
  try {
    const value = read(key);
    return value === "off" || value?.startsWith(grantPrefix) ? value : null;
  } catch {
    return "off";
  }
};
const current = () => analyticsChoice((name) => localStorage.getItem(name));
export const browserId = () => {
  const id = current();
  return id && id !== "off" ? id : undefined;
};

export const offerAnalytics = (start: (id: string) => void) => {
  const id = browserId();
  if (id) start(id);
  const controls = document.getElementById("analytics-choice");
  if (current() !== null && !controls) return;
  const box = document.createElement("aside");
  box.setAttribute("aria-label", "Optional analytics");
  box.className = controls
    ? cn("mb-8 space-y-3 rounded-lg border p-4 text-sm")
    : cn(
        "fixed right-4 bottom-4 z-50 max-w-sm space-y-3 rounded-lg border bg-background p-4 text-sm shadow-lg max-sm:left-4",
      );
  const text = document.createElement("p");
  text.textContent =
    "Allow optional analytics to help us improve setup and reliability? We collect feature usage and recognized search sources without webhook contents. ";
  const link = document.createElement("a");
  link.href = "/privacy#analytics-choice";
  link.className = cn("underline");
  link.textContent = "Privacy notice";
  text.append(link);
  const actions = document.createElement("div");
  actions.className = cn("flex gap-2");
  for (const enabled of [false, true]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = cn(
      "cursor-pointer rounded-md border px-3 py-1.5 font-medium hover:bg-muted",
    );
    button.textContent = enabled ? "Allow analytics" : "Decline";
    button.onclick = () => {
      try {
        const next = enabled
          ? (id ?? grantPrefix + crypto.randomUUID())
          : "off";
        localStorage.setItem(key, next);
        if (enabled && !id) start(next);
        if (controls)
          box.textContent = enabled ? "Analytics allowed." : "Analytics off.";
        else box.remove();
      } catch {
        box.textContent =
          "Analytics are off because this browser blocks storage.";
      }
    };
    actions.append(button);
  }
  box.append(text, actions);
  (controls ?? document.body).append(box);
};
