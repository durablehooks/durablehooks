/** Optional measurement across the hosted site and dashboard. A refusal
 * stores only the preference. Storage disabled or unavailable means off. */
import { cn } from "#lib/cn";
// Only the current prompt covers referrals. Keep its grant invisible to
// older tabs, whose Allow handler can replay any ID it read on page load.
// A legacy write after a current grant always supersedes it.
const legacyKey = "durablehooks.analytics.v1";
const key = "durablehooks.analytics.v2";

export const analyticsChoice = (read: (name: string) => string | null) => {
  try {
    const grant = read(key);
    const legacy = read(legacyKey);
    if (legacy !== null) return legacy === "off" ? "off" : null;
    return grant;
  } catch {
    return "off";
  }
};

export const saveAnalyticsChoice = (
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  enabled: boolean,
) => {
  if (!enabled) {
    storage.setItem(legacyKey, "off");
    storage.removeItem(key);
    return "off";
  }
  // Clear the old choice as the first storage operation. Never delete a
  // refusal written during or after the grant. An explicit Allow starts
  // a fresh identity because the old one may have been revoked in a rollback.
  const next = crypto.randomUUID();
  storage.removeItem(legacyKey);
  storage.setItem(key, next);
  return analyticsChoice((name) => storage.getItem(name)) === next
    ? next
    : "off";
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
        const next = saveAnalyticsChoice(localStorage, enabled);
        if (next !== "off" && !id) start(next);
        if (controls)
          box.textContent =
            next !== "off"
              ? "Analytics allowed. Reload any open dashboard tabs to apply this choice."
              : "Analytics off.";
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
