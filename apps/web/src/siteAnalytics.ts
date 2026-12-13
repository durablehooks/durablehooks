/** No SDK or DOM scraping on the public site. Only fixed event names and
 * page and referral categories reach the same-origin ingestion proxy after opt-in. */
import { browserId, offerAnalytics } from "./AnalyticsChoice.ts";
import { referralSource, sitePage } from "./ProductEvents.ts";

const page = sitePage(location.pathname);
const capture = (event: string) => {
  const id = browserId();
  if (!id || !page) return;
  void fetch("/ember/i/v0/e/", {
    method: "POST",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    keepalive: true,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      api_key: process.env.DURABLEHOOKS_POSTHOG_KEY,
      event,
      properties: {
        distinct_id: id,
        $process_person_profile: false,
        $geoip_disable: true,
        page,
        referral_source:
          event === "site page viewed" && page !== "inbox"
            ? referralSource(document.referrer, location.search)
            : undefined,
      },
    }),
  }).catch(() => undefined);
};
offerAnalytics(() => {
  if (!page) return;
  capture("site page viewed");
  if (page === "inbox" && document.getElementById("capture")) {
    capture(
      document.getElementById("waiting")
        ? "empty inbox viewed"
        : "populated inbox viewed",
    );
  }
  document.getElementById("quickstart")?.addEventListener("toggle", () => {
    if (document.getElementById("quickstart")?.matches(":popover-open"))
      capture("quickstart opened");
  });
  document.addEventListener("click", (e) => {
    if (!(e.target instanceof Element)) return;
    const target = e.target.closest("a,button");
    switch (target?.getAttribute("href")) {
      case "/app/sign-up":
        return capture("sign up clicked");
      case "/app/sign-in":
        return capture("sign in clicked");
      case "/pricing":
        return capture("pricing clicked");
      case "/docs/sending":
        return capture("send guide clicked");
      case "/docs/quickstart":
        return capture("receive guide clicked");
      case "/docs/local-development":
        return capture("local guide clicked");
    }
    switch (target?.getAttribute("data-prompt")) {
      case "receive":
        return capture("receive prompt requested");
      case "send":
        return capture("send prompt requested");
    }
    if (target?.getAttribute("data-copy") === "capture")
      capture("inbox url copy attempted");
  });
  document.addEventListener("submit", (e) => {
    if (
      e.target instanceof HTMLFormElement &&
      e.target.getAttribute("action") === "/inbox"
    )
      capture("inbox requested");
  });
});
