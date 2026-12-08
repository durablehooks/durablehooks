/**
 * The hosted service's domain, named once for the bootstrap: the zone CI's
 * token may put custom domains on (`CiDeployToken`), and the subdomain
 * account mail is sent from (`bootstrap.run.ts`).
 *
 * It is fixed for good. Every passkey is bound to the domain the dashboard
 * and the control plane are served under (`apps/api/src/RelyingParty.ts`),
 * so serving them anywhere else would void every passkey anyone made. The
 * deploy names the same domain, as `DURABLEHOOKS_DOMAIN`, and the same
 * sender, as `DURABLEHOOKS_MAIL_FROM`, in `.github/workflows/deploy.yml`:
 * the workflow cannot import this module, so change both together, which
 * should never be needed.
 */

/** The domain the service is served at: the site and `api.`, `in.`, `admin.`. */
export const domain = "durablehooks.com";

/**
 * The subdomain account mail (codes, resets, invitations) is sent from,
 * through Cloudflare Email Sending. A subdomain of its own, so its sending
 * records (DKIM, SPF, the return path) never touch the domain's own mail.
 */
export const sendingSubdomain = `mail.${domain}`;
