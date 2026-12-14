/** Progressive enhancement for the private page only. No credentials or
 * webhook bodies in JS state. Stop polling once the first request arrives. */
for (const button of document.querySelectorAll<HTMLButtonElement>(
  "button[data-copy]",
)) {
  const source = document.getElementById(button.dataset.copy ?? "");
  if (!source || !navigator.clipboard) continue;
  button.hidden = false;
  if (source.id === "agent") source.hidden = true;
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
  let remaining = 60;
  const poll = async () => {
    if (!document.hidden) {
      try {
        const response = await fetch("/inbox", {
          headers: { accept: "application/json" },
          cache: "no-store",
        });
        if (response.ok && (await response.text()) !== "0")
          return location.reload();
        if (!response.ok) remaining = 0;
      } catch {
        remaining = 0;
      }
    }
    if (--remaining > 0) setTimeout(() => void poll(), 3000);
    else waiting.textContent = "Refresh to check for new requests.";
  };
  setTimeout(() => void poll(), 3000);
}

const eventChoice = document.querySelector<HTMLSelectElement>(
  "select#event[data-base]",
);
if (eventChoice)
  eventChoice.onchange = () => {
    location.assign(
      eventChoice.dataset.base + encodeURIComponent(eventChoice.value),
    );
  };
