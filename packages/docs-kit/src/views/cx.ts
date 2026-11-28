/**
 * Joins class names, leaving out the ones a condition turned off. Every
 * class in the kit's views is written inside it.
 *
 * It does not settle conflicts: a `class` a host passes to a view is added
 * after the view's own, and Tailwind, not the order of the names, decides
 * which of two classes that set the same property wins. To change what a
 * view already sets, replace the view. A host with a merging function
 * (`tailwind-merge`) uses it in its own views, which is where it belongs:
 * the kit depends on nothing for styling.
 */
type ClassValue = string | false | null | undefined;

export const cx = (...classes: ReadonlyArray<ClassValue>): string =>
  classes
    .filter((each): each is string => typeof each === "string" && each !== "")
    .join(" ");
