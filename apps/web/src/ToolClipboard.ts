/** Copy only the displayed agent task. Select it for manual copying when the browser refuses. */
export const toolClipboard = () => {
  const button = document.querySelector<HTMLButtonElement>("#copy-tool-task");
  const label = button?.querySelector("span");
  const text = document.getElementById("tool-task");
  const details = text?.closest("details");
  if (!button || !label || !text || !details) return;
  const original = label.textContent;
  let revision = 0;
  button.hidden = false;
  button.onclick = async () => {
    const current = ++revision;
    try {
      await navigator.clipboard.writeText(text.textContent ?? "");
      if (current !== revision) return;
      label.textContent = "Prompt copied";
    } catch {
      if (current !== revision) return;
      details.open = true;
      window.getSelection()?.selectAllChildren(text);
      label.textContent = "Copy the text below";
    }
    window.setTimeout(() => {
      if (current === revision) label.textContent = original;
    }, 2000);
  };
  return (prompt: string) => {
    revision++;
    label.textContent = original;
    text.textContent = prompt;
  };
};
