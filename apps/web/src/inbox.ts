/** Progressive enhancement for the private page only. No credentials or
 * webhook bodies in JS state. Bound background polling and stop while the tab is hidden. */
import { toolClipboard } from "./ToolClipboard.ts";
import { enableDownloads } from "./BodyDownload.ts";
import { formattedBody } from "./lib/FormattedBody.ts";

for (const raw of document.querySelectorAll<HTMLElement>("[data-original]")) {
  raw.textContent = decodeURIComponent(raw.dataset.original!);
  raw.removeAttribute("data-original");
}
// Without JavaScript the same requests are individually expandable.
const list = document.getElementById("request-list");
if (list) {
  const buttons = list.querySelectorAll("button");
  const select = (active: HTMLButtonElement) => {
    for (const button of buttons) {
      const request = document.getElementById(
        button.getAttribute("aria-controls")!,
      );
      if (!(request instanceof HTMLDetailsElement)) continue;
      const selected = active === button;
      button.setAttribute("aria-pressed", String(selected));
      request.hidden = !selected;
      request.open = selected;
      request.querySelector("summary")!.hidden = true;
    }
  };
  for (const button of buttons) button.onclick = () => select(button);
  if (buttons[0]) select(buttons[0]);
  list.hidden = false;
}
enableDownloads();
toolClipboard();
for (const button of document.querySelectorAll<HTMLButtonElement>(
  "button[data-format]",
)) {
  const raw = document.getElementById("raw-" + button.dataset.format)!;
  const formatted = document.getElementById(
    "formatted-" + button.dataset.format,
  )!;
  button.hidden = false;
  button.onclick = () => {
    if (formatted.hidden) {
      const text = formattedBody(raw.textContent ?? "");
      if (text === undefined) {
        button.textContent = "Can’t format this body";
        button.disabled = true;
        return;
      }
      formatted.textContent = text;
    }
    raw.hidden = !raw.hidden;
    formatted.hidden = !raw.hidden;
    button.textContent = raw.hidden ? "Show raw body" : "Format JSON";
  };
}
for (const button of document.querySelectorAll<HTMLButtonElement>(
  "button[data-copy]",
)) {
  const source = document.getElementById(button.dataset.copy ?? "");
  if (!source || !navigator.clipboard) continue;
  button.hidden = false;
  const label = button.textContent;
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(source.textContent ?? "");
      button.textContent = "Copied";
    } catch {
      source.hidden = false;
      button.textContent = "Select and copy manually";
    }
    setTimeout(() => {
      button.textContent = label;
    }, 2000);
  };
}
const waiting = document.getElementById("waiting");
if (waiting) {
  const count = waiting.dataset.count ?? "0";
  let remaining = 60;
  const poll = async () => {
    if (!document.hidden) {
      try {
        const response = await fetch("/inbox", {
          headers: { accept: "application/json" },
          cache: "no-store",
        });
        if (response.ok && (await response.text()) !== count)
          return location.reload();
        if (response.status === 404 && waiting.dataset.count !== undefined)
          return location.replace("/start");
        if (!response.ok) remaining = 0;
      } catch {
        remaining = 0;
      }
    }
    if (!document.hidden) remaining--;
    if (remaining > 0) setTimeout(() => void poll(), 3000);
    else waiting.textContent = "Refresh to check for new requests.";
  };
  setTimeout(() => void poll(), 3000);
}

// A tab may sign up, switch accounts or return to a different inbox.
// Only a click on Keep authorizes the matching offer in this tab.
for (const link of document.querySelectorAll<HTMLAnchorElement>(
  "a[data-keep]",
)) {
  link.addEventListener("click", () => {
    try {
      sessionStorage.setItem("dh.keep", link.dataset.keep!);
    } catch {
      /* Show the manual offer if storage is unavailable. */
    }
  });
}
const expiry = document.getElementById("expiry");
if (expiry) {
  const duration = Number(expiry.dataset.expires);
  const start = performance.now();
  const check = () => {
    const left = duration - (performance.now() - start);
    if (left <= 0) return location.replace("/start");
    expiry.textContent = Math.ceil(left / 60000) + " min left";
    setTimeout(check, Math.min(15000, left));
  };
  check();
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) location.reload();
  });
}
