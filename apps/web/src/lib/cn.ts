/**
 * Joins class names and settles conflicts between them: of two classes that
 * set the same property, the later one wins. It is what lets a component
 * take a `class` option that overrides its own classes.
 *
 * Every class in the web module is written inside a call to this function,
 * which is also how the design lint finds the classes to check.
 */
import { extendTailwindMerge } from "tailwind-merge";

/**
 * The names `styles/main.css` adds to Tailwind's own, which a merge has to
 * be told about: without them `shadow-float` reads as a shadow's colour
 * and does not replace `shadow-sm`. Add a name here when the theme gains a
 * shadow or a container width.
 */
const merge = extendTailwindMerge({
  extend: {
    theme: {
      shadow: ["float", "inbound", "outbound", "spectrum"],
      container: ["page", "site"],
    },
  },
});

type ClassValue = string | false | null | undefined;

export const cn = (...classes: ReadonlyArray<ClassValue>): string =>
  merge(classes.filter((each): each is string => typeof each === "string"));
