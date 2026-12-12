# Self-host Durablehooks

This source distribution is the Apache-2.0 core. It supports one workspace
with multiple members and environments. Run it in a fresh directory with the
Bun version in package.json.

```sh
bun install --frozen-lockfile
bun run build
bun check
bun run dev
```

Open http://localhost:4402/app. The development command disables sign-in
and uses a local environment. Keep it on your own machine.

For local sign-in, set DURABLEHOOKS_OPERATORS to your email and run
`bun alchemy dev --stage dev_team` instead. Create the first workspace
with your account before allowing anyone else to sign up. Invitations
require mail. The admin site, subscriptions and billing are absent.
Use a separate Cloudflare account or fresh stage for this stack. Do not
point it at a hosted service database.

## Your own Cloudflare account

For a fresh deployment, provision the following Workers secrets in the
account’s `default_secrets_store` before deploying.

- `DURABLEHOOKS_OPERATORS` holds your initial account email for sign-up.
- `DURABLEHOOKS_SECRETS_KEY` holds 32 random bytes encoded as 64 hexadecimal
  characters. Store a secure backup. Changing this value can make existing
  webhook credentials unreadable.

Use a Cloudflare profile for your own account. From the exported directory,
run `bun alchemy deploy --stage team --profile <your-profile>`. Keep the
local Alchemy state for that stage. Leave sign-in enabled and configure
`DURABLEHOOKS_MAIL_FROM` with a verified sender to invite teammates.
The repository’s hosted bootstrap and deployment workflows are excluded.
