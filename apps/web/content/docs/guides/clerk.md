---
title: Verify Clerk webhooks in Next.js
description: Handle a Clerk user.created webhook and diagnose a signature failure in an App Router route.
---

In Clerk, select the endpoint receiving `user.created`. Save its signing secret as `CLERK_WEBHOOK_SIGNING_SECRET` in the server environment and restart Next.js.

## Check the route

1. Create a POST handler at `app/api/webhooks/clerk/route.ts`. Allow Clerk to reach this route without a browser session. Require a valid webhook signature.
2. Pass the original request to [verifyWebhook](https://clerk.com/docs/reference/backend/verify-webhook) from `@clerk/backend/webhooks`. Await it before reading the event. Reject a verification failure.
3. For `user.created`, use the Clerk user ID as a unique key. Return success after the user record is durable.

## Diagnose the response

A redirect to sign-in means the request hit session middleware. A missing body can mean an earlier handler consumed the stream. For a signature mismatch, check the endpoint secret and the `svix-id`, `svix-timestamp` and `svix-signature` headers together.

[Connect the source](/docs/verifying-signatures#providers) with the Svix preset when receiving through Durablehooks. Verify the [destination signature](/docs/signed-deliveries) separately with its own key. Send the same test user twice and confirm only one row exists.
