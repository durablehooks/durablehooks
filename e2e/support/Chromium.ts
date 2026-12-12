/** Share the runner's engine handle with journeys that inspect network requests or install a virtual passkey. */
import { surfaceOf, web, type WebEngine } from "@e2e-dev/web/engine";

export const phone = { width: 420, height: 760 };
export const chromium = web({ viewport: phone });

/** The handle must be the one the runner started for this attempt. */
export const liveSurface = (engine: WebEngine) => {
  const live = surfaceOf(engine);
  if (!live) throw new Error("Expected the web engine");
  return live;
};
