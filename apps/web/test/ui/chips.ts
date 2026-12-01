/**
 * The chips a screen puts in its filter bar, as the screen declares them. A
 * scene shows a screen's own markup and not a child's, so a screen's test
 * reads what it gave each `Filter` (its value, its default, its choices and
 * their counts) rather than what the chip draws, which `FilterBar.test.ts`
 * checks once.
 */
import { Scene } from "@effect/ui/testing";
import { Filter } from "#ui/filter";

export interface Chip {
  readonly label: string;
  readonly value: string;
  readonly defaultValue?: string;
  readonly choices: ReadonlyArray<{
    readonly value: string;
    readonly label: string;
    readonly count?: string;
  }>;
}

/** The chip at `key` in the scene's view, if the screen draws one. */
export const chip = (
  s: { readonly view: unknown },
  key: string,
): Chip | undefined =>
  Scene.children(s.view as never, Filter).find((child) => child.key === key)
    ?.props as Chip | undefined;

/** Every chip in the scene's view, by label, in order. */
export const chipLabels = (s: { readonly view: unknown }): Array<string> =>
  Scene.children(s.view as never, Filter).map(
    (child) => (child.props as Chip).label,
  );

/** A chip's choices, each as its label and, when it has one, its count. */
export const choicesOf = (found: Chip | undefined): Array<string> =>
  (found?.choices ?? []).map((choice) =>
    choice.count === undefined
      ? choice.label
      : `${choice.label} ${choice.count}`,
  );
