/**
 * Reading a submitted form. The dashboard's forms are not controlled: a
 * screen reads its fields from the `submit` event's entries, once, when the
 * person sends it.
 */

/**
 * The value of the field called `name`, or the empty string when the form
 * has none. A password is read with this too, and wrapped in
 * `Redacted.make` at once, before it goes into a message.
 */
export const field = (
  entries: ReadonlyArray<readonly [name: string, value: string]>,
  name: string,
): string => entries.find(([each]) => each === name)?.[1] ?? "";
