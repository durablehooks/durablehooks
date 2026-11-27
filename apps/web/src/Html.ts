/**
 * The little the pages need to write HTML safely as strings: escaping, and
 * a reference to a symbol in the sprite. The site has no client framework,
 * so pages are template strings, and every value put into one goes through
 * `escape`.
 */
import type { IconId } from "./Content.ts";

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Text or an attribute value, made safe to put between tags or quotes. */
export const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => entities[character] ?? character);

/** An `<svg>` that draws one symbol of the sprite at `sprite`. */
export const icon = (
  sprite: string,
  id: IconId,
  options: {
    readonly size: number;
    readonly width?: number;
    readonly className?: string;
    /** Names the icon for a screen reader. Without it the icon is hidden. */
    readonly label?: string;
  },
): string => {
  const className = options.className
    ? ` class="${escape(options.className)}"`
    : "";
  const role = options.label
    ? ` role="img" aria-label="${escape(options.label)}"`
    : ` aria-hidden="true"`;
  return `<svg width="${options.width ?? options.size}" height="${options.size}"${className}${role}><use href="${escape(sprite)}#${escape(id)}" /></svg>`;
};
