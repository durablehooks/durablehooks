/** A local clipboard enhancement only. With no script, a link to the
 * same prompt in the guide remains usable. If permission is denied,
 * select the full text in place so the visitor can still copy it. */
import { toolClipboard } from "./ToolClipboard.ts";

toolClipboard();
declare const DURABLEHOOKS_AGENT_PROMPTS: Readonly<
  Record<"receive" | "send", string>
>;

for (const button of document.querySelectorAll<HTMLButtonElement>(
  "button[data-prompt]",
)) {
  const direction = button.dataset.prompt;
  const fallback = button.previousElementSibling;
  const manual = button.nextElementSibling;
  const label = button.querySelector("span");
  if (
    (direction !== "receive" && direction !== "send") ||
    !(fallback instanceof HTMLAnchorElement) ||
    !(manual instanceof HTMLTextAreaElement) ||
    !label
  )
    continue;

  const prompt = DURABLEHOOKS_AGENT_PROMPTS[direction];
  const original = label.textContent;
  button.hidden = false;
  fallback.hidden = true;
  let reset: number | undefined;
  button.onclick = async () => {
    window.clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(prompt);
      manual.hidden = true;
      label.textContent = "Copied";
      reset = window.setTimeout(() => {
        label.textContent = original;
      }, 2000);
    } catch {
      manual.value = prompt;
      manual.hidden = false;
      label.textContent = "Copy the text below";
      manual.focus();
      manual.select();
    }
  };
}
