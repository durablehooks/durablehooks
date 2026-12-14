/** Read the original body only on demand. Never export headers, cookies or a capture URL. */
export const enableDownloads = () => {
  for (const panel of document.querySelectorAll<HTMLElement>("[data-export]")) {
    const source = document.getElementById(panel.dataset.export ?? "");
    const button = panel.querySelector("button");
    if (!source || !button) continue;
    panel.hidden = false;
    const copy = panel.querySelector<HTMLButtonElement>("[data-copy-command]");
    const command = panel.querySelector("pre");
    if (copy && command && navigator.clipboard) {
      copy.hidden = false;
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(command.textContent ?? "");
          copy.textContent = "Copied";
        } catch {
          copy.textContent = "Select the command to copy";
        }
        setTimeout(() => {
          copy.textContent = "Copy cURL";
        }, 2000);
      };
    }
    button.onclick = () => {
      const body =
        source instanceof HTMLTextAreaElement
          ? source.value
          : (source.textContent ?? "");
      const file = URL.createObjectURL(
        new Blob([body], { type: "application/octet-stream" }),
      );
      const link = document.createElement("a");
      link.href = file;
      link.download = "body.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(file), 1000);
    };
  }
};
