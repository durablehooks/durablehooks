/** Standalone browser reviews. No scripts, analytics or remote assets. Keep
 * the Origin header on same-origin form submissions, but never send clients
 * the authorization URL as a referrer. */
import { HttpServerResponse } from "effect/http";

export const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export const page = (
  title: string,
  content: string,
  status = 200,
  callback?: URL,
) =>
  HttpServerResponse.text(
    `<!doctype html><html lang="en"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escape(title)} · Durablehooks</title>
  <style>
  *{box-sizing:border-box}body{font:1rem/1.5 system-ui;color:#1c2220;background:#f6f7f5;margin:0}
  main{max-width:36rem;background:white;border:1px solid #dfe4df;margin:6vh auto;padding:clamp(1.25rem,5vw,2rem);border-radius:1rem;overflow-wrap:anywhere}
  h1,h2{line-height:1.2;letter-spacing:-.035em}h1{font-size:1.65rem}h2{font-size:1.2rem;margin-top:2rem}
  a{color:#14614c}header{font-weight:650}p,small{color:#454e49}small{display:block}
  fieldset,article,li{border:0;border-top:1px solid #e8ebe7;padding:1rem 0;margin:0;min-width:0}
  ul{list-style:none;padding:0}legend{font-weight:600;padding:0}label{display:block;margin:.75rem 0}
  input{accent-color:#14614c}select,button{font:inherit;padding:.6rem .9rem;border:1px solid #ccd3cc;border-radius:.55rem;background:white;color:inherit}
  select{width:100%;margin-top:.4rem}button{margin:.4rem .4rem 0 0;cursor:pointer;font-weight:550}
  button[value=allow],button[value=approve]{background:#16231f;color:white;border-color:#16231f}
  pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f7f5;padding:1rem;border-radius:.5rem}
  @media(max-width:38rem){main{margin:0;border-radius:0;border:none}}
  </style><main><header>Durablehooks</header><h1>${escape(title)}</h1>${content}</main></html>`,
    {
      status,
      contentType: "text/html; charset=utf-8",
      headers: {
        "cache-control": "private, no-store",
        "referrer-policy": "same-origin",
        "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'${callback ? " " + callback.origin : ""}`,
        "x-frame-options": "DENY",
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex",
      },
    },
  );
