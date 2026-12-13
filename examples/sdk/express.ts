/** Express 5. Mount before any JSON middleware to preserve signed bytes. */
import express from "express";
import { receive } from "./receive.ts";
export const app = express();
app.post(
  "/webhooks",
  express.raw({ type: "application/json", inflate: false, limit: "5mb" }),
  async (req, res) => {
    if (!Buffer.isBuffer(req.body)) return res.sendStatus(415);
    const headers = new Headers();
    for (const name of [
      "webhook-id",
      "webhook-timestamp",
      "webhook-signature",
    ]) {
      const value = req.get(name);
      if (value) headers.set(name, value);
    }
    const reply = await receive(
      headers,
      req.body,
      process.env.DURABLEHOOKS_SIGNING_SECRET ?? "",
    );
    res
      .status(reply.status)
      .type("json")
      .send(await reply.text());
  },
);
