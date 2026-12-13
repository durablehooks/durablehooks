/** Stable, low-cardinality events. A command finishing (including a typed
 * failure) is not itself evidence that the operation succeeded. */
const outcomes = new Map<string, string>([
  ["session/SubmitCredentials:silent", "credentials accepted"],
  ["session/SubmitCredentials:FailedSignIn", "credentials refused"],
  ["session/SubmitCredentials:SucceededSendCode", "confirmation requested"],
  ["session/ConfirmEmail:silent", "email confirmed"],
  ["session/SignInWithPasskey:silent", "passkey sign in succeeded"],
  ["places/SetUpFirstEnvironment:SucceededSetUp", "first environment opened"],
  [
    "places/CreateEnvironment:SucceededCreateEnvironment",
    "environment created",
  ],
  ["inbox/Claim:Kept", "inbox kept"],
  ["routing/SetupProvider:Redirecting", "provider approval started"],
  ["routing/SetupProvider:Connected", "provider connected"],
  ["routing/ConnectDestination:SucceededConnect", "destination connected"],
  ["setup/SendFirstTestEvent:SucceededSendTestEvent", "setup test event sent"],
  ["setup/ReplayFirstRequest:SucceededReplay", "setup replay requested"],
  ["setup/RetryDelivery:Replayed", "setup retry requested"],
  ["setup/CopyAgentPrompt:CompletedCopyPrompt", "agent prompt copy attempted"],
  ["sources/SendTestEvent:SucceededSendTestEvent", "source test event sent"],
  ["secrets/SetSourceSecret:SucceededSetSecret", "verification secret saved"],
  ["requests/ReplayRequest:SucceededReplayRequest", "request replay requested"],
  ["requests/CheckRequest:SucceededCheckRequest", "signature rechecked"],
  [
    "deliveries/ReplayDelivery:SucceededReplayDelivery",
    "delivery replay requested",
  ],
  ["deliveries/CancelDelivery:silent", "delivery cancelled"],
  [
    "deliveries/ReplayFailed:SucceededReplayFailed",
    "failed deliveries replay requested",
  ],
  ["issues/AcknowledgeIssue:ChangedIssue", "issue acknowledged"],
  ["issues/ResolveIssue:ChangedIssue", "issue resolved"],
  ["keys/IssueKey:SucceededIssueKey", "api key issued"],
  ["alerts/SetAlerts:Succeeded", "alerts configured"],
  ["alerts/SendTestAlert:Succeeded", "test alert requested"],
  ["passkeys/AddPasskey:SucceededAddPasskey", "passkey added"],
  ["invitations/InviteMember:SucceededInvite", "member invited"],
  ["usage/ManageBilling:CheckoutOpened", "checkout opened"],
  ["usage/ManageBilling:PortalOpened", "billing portal opened"],
  ["usage/ManageBilling:ChangeRequested", "plan change requested"],
  ["usage/ManageBilling:Failed", "billing action failed"],
]);

export const milestone = (command: string, result: string) =>
  outcomes.get(command + ":" + result);
export const sitePage = (path: string) => {
  switch (path) {
    case "/":
      return "home";
    case "/start":
      return "quickstart";
    case "/inbox":
      return "inbox";
    case "/tools/webhook-tester":
      return "webhook tester";
    case "/pricing":
      return "pricing";
    case "/docs/quickstart":
      return "receiving guide";
    case "/docs/sending":
      return "sending guide";
    case "/docs/cli":
      return "cli guide";
    case "/docs/plans-and-usage":
      return "plans guide";
    default:
      if (path === "/blog" || path.startsWith("/blog/")) return "blog";
      if (path === "/compare" || path.startsWith("/compare/"))
        return "comparison";
      return path === "/docs" || path.startsWith("/docs/") ? "docs" : undefined;
  }
};

// Keep attribution on the entry event. The consented browser ID connects
// it to later milestones, so no campaign data needs to persist in storage.
const sources = new Map([
  ["chatgpt.com", "ChatGPT"],
  ["chat.openai.com", "ChatGPT"],
  ["claude.ai", "Claude"],
  ["perplexity.ai", "Perplexity"],
  ["google.com", "Google"],
  ["google.co.uk", "Google"],
  ["bing.com", "Bing"],
]);
export const referralSource = (referrer: string, search: string) => {
  const url = URL.parse(referrer);
  const source =
    url?.protocol === "https:"
      ? sources.get(url.hostname.replace(/^www\./, ""))
      : undefined;
  if (source) return source;
  const campaign = new URLSearchParams(search).get("utm_source");
  return campaign ? sources.get(campaign.toLowerCase()) : undefined;
};
