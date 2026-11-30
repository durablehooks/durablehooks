/**
 * Outage: the destination is down for 20 minutes a day, from 03:00 UTC,
 * answering 503, and answers 200 the rest of the time. An event sent in
 * the window must be retried until the window is over and then delivered;
 * the documented schedule's first five waits come to more than 40 minutes,
 * so it is. Under a schedule too short to outlast the window, the check
 * still holds the service to retrying on every wait and stopping when the
 * schedule is used up.
 */
import { at, Outage } from "../domain/Answer.ts";
import type { Scenario } from "../domain/Scenario.ts";

export const outageWindow = new Outage({
  startMinuteOfDay: 3 * 60,
  minutes: 20,
  during: at(503),
  otherwise: at(200),
});

export const outage: Scenario = {
  name: "outage",
  expects:
    "Sent during the daily 20-minute outage, it is retried until the outage is over and then delivered; sent outside it, it is delivered at once.",
  perHour: 30,
  source: "outage",
  provider: "stripe",
  body: () => "json",
  receivers: [{ name: "outage", answers: outageWindow }],
  replay: false,
  sampled: false,
};
