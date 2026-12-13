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
    // A reader can straddle a re-approval. Never pair the previous
    // identity with a newly cleared refusal.
    return grant === read(key) ? grant : null;
  } catch {
    return "off";
  }
};

type Preferences = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const saveAnalyticsChoice = (storage: Preferences, enabled: boolean) => {
  // Retire the previous identity before changing the shared preference.
  // The write to legacyKey orders choices across releases. Nothing after
  // that write may erase a later refusal or clean up a successor's ID.
  if (!enabled) {
    storage.removeItem(key);
    storage.setItem(legacyKey, "off");
    return "off";
  }
  const next = crypto.randomUUID();
  // If approval stops before the fresh ID is durable, keep a refusal
  // rather than showing the prompt again on the next page.
  storage.setItem(key, "off");
  storage.removeItem(legacyKey);
  storage.setItem(key, next);
  return analyticsChoice((name) => storage.getItem(name)) === next
    ? next
    : "off";
};

// Only a one-write refusal is safe when the lock API is missing or denied.
export const requestAnalyticsChoice = async (
  storage: Preferences,
  enabled: boolean,
  manager: Pick<LockManager, "request"> | undefined,
) => {
  if (manager) {
    try {
      return await manager.request(key, () =>
        saveAnalyticsChoice(storage, enabled),
      );
    } catch (error) {
      if (enabled) throw error;
    }
  }
  if (enabled) throw new Error("Analytics requires Web Locks");
  storage.setItem(legacyKey, "off");
  return "off";
};

const locks = () => {
  try {
    return navigator.locks;
  } catch {
    return undefined;
  }
};
const current = () =>
  locks() ? analyticsChoice((name) => localStorage.getItem(name)) : "off";
export const browserId = () => {
  const id = current();
  return id && id !== "off" ? id : undefined;
};

export const offerAnalytics = (start: (id: string) => void) => {
  const manager = locks();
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
  text.textContent = manager
    ? "Allow optional analytics to help us improve setup and reliability? We collect feature usage and recognized search sources without webhook contents. "
    : "Optional analytics are off because this browser cannot coordinate choices across tabs. ";
  const link = document.createElement("a");
  link.href = "/privacy#analytics-choice";
  link.className = cn("underline");
  link.textContent = "Privacy notice";
  text.append(link);
  const error = document.createElement("p");
  error.setAttribute("role", "alert");
  const actions = document.createElement("div");
  actions.className = cn("flex gap-2");
  for (const enabled of [false, true]) {
    if (enabled && !manager) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.className = cn(
      "cursor-pointer rounded-md border px-3 py-1.5 font-medium hover:bg-muted",
    );
    button.textContent = enabled ? "Allow analytics" : "Decline";
    const choose = async () => {
      try {
        const next = await requestAnalyticsChoice(
          localStorage,
          enabled,
          manager,
        );
        if (next !== "off" && !id) start(next);
        if (controls)
          box.textContent =
            next !== "off"
              ? "Analytics allowed. Reload any open dashboard tabs to apply this choice."
              : "Analytics off.";
        else box.remove();
      } catch {
        error.textContent =
          "Couldn’t save your analytics choice. Check your browser settings and try again.";
        box.append(error);
      }
    };
    button.onclick = () => {
      void choose();
    };
    actions.append(button);
  }
  box.append(text, actions);
  (controls ?? document.body).append(box);
};
