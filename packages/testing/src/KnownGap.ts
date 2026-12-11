/**
 * An expected failure in a unit test: an expectation that is right and
 * that the product does not meet yet, as the integration layer's
 * `failing` and `gap` (`test/integration/KnownGap.ts`) and the end-to-end
 * layer's `failing` journeys are.
 *
 *   knownGap("what the product does instead", () => expect(...))
 *
 * Bun's `test.failing` would pass a test that fails any way at all. So
 * only the expectation the product does not meet goes in here, and every
 * other line of the test runs as usual: it fails if a step that sets it up
 * fails, and it fails if the expectation holds (the product has caught
 * up: call the expectation plainly, and drop the gap).
 */

/** Runs `expectation`, which must fail while the gap is open. */
export const knownGap = (reason: string, expectation: () => void): void => {
  try {
    expectation();
  } catch {
    console.warn(`Expected failure: ${reason}`);
    return;
  }
  throw new Error(
    `Marked a known gap (${reason}), and it holds now: the product does this. Call the expectation plainly, without knownGap.`,
  );
};
