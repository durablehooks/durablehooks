/**
 * A software authenticator, for the tests: what a browser and a passkey
 * provider do between the sign-in system's two calls, so a test can add a
 * passkey and sign in with it without either.
 *
 * It holds one P-256 key made with WebCrypto, as a platform authenticator
 * holds one passkey. Asked to make a credential (`create`), it answers
 * with attestation "none", as nearly every passkey provider does; asked to
 * sign in (`get`), it signs the challenge with its key and a counter that
 * goes up each time. Both say they verified their person (the `UV` flag),
 * as the deployment requires. The origin it reports is the page's, which
 * a test chooses: a browser reports the page's own, which no page can
 * choose.
 *
 * Its answers are the JSON a browser's `PublicKeyCredential.toJSON()`
 * gives, which the sign-in system takes as it is. A test can also have it
 * spoil a signature, to see one refused.
 */
import { createHash } from "node:crypto";

/** Base64url without padding, as WebAuthn's JSON has every byte string. */
const b64url = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString("base64url");

const sha256 = (bytes: Uint8Array | string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(createHash("sha256").update(bytes).digest());

const concat = (
  ...parts: ReadonlyArray<Uint8Array>
): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** What the encoder below takes: CBOR's few types that WebAuthn uses. */
type Cbor = number | string | Uint8Array | ReadonlyArray<readonly [Cbor, Cbor]>;

/** A CBOR head: a major type and an argument. */
const head = (major: number, value: number): Uint8Array => {
  const type = major << 5;
  if (value < 24) return Uint8Array.of(type | value);
  if (value < 0x100) return Uint8Array.of(type | 24, value);
  if (value < 0x10000)
    return Uint8Array.of(type | 25, value >> 8, value & 0xff);
  return Uint8Array.of(
    type | 26,
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  );
};

/** CBOR, with a map written as its entries in order. */
const cbor = (value: Cbor): Uint8Array => {
  if (typeof value === "number") {
    return value >= 0 ? head(0, value) : head(1, -1 - value);
  }
  if (typeof value === "string") {
    const bytes = new TextEncoder().encode(value);
    return concat(head(3, bytes.length), bytes);
  }
  if (value instanceof Uint8Array) {
    return concat(head(2, value.length), value);
  }
  return concat(
    head(5, value.length),
    ...value.flatMap(([key, entry]) => [cbor(key), cbor(entry)]),
  );
};

/** A signature as WebCrypto gives it (r and s) in the DER WebAuthn sends. */
const der = (raw: Uint8Array): Uint8Array => {
  const integer = (bytes: Uint8Array) => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start++;
    const trimmed = bytes.slice(start);
    const padded =
      (trimmed[0] ?? 0) & 0x80 ? concat(Uint8Array.of(0), trimmed) : trimmed;
    return concat(Uint8Array.of(0x02, padded.length), padded);
  };
  const body = concat(integer(raw.slice(0, 32)), integer(raw.slice(32)));
  return concat(Uint8Array.of(0x30, body.length), body);
};

const flags = { userPresent: 0x01, userVerified: 0x04, attested: 0x40 };

/** What the sign-in system asks a browser to make a passkey with. */
export interface CreationOptions {
  readonly challenge: string;
  readonly rp: { readonly id?: string; readonly name: string };
  readonly user: { readonly id: string; readonly name: string };
}

/** What the sign-in system asks a browser to sign in with. */
export interface RequestOptions {
  readonly challenge: string;
  readonly rpId?: string;
}

export interface Authenticator {
  /** The credential's identifier, once made: what the server keys it by. */
  readonly credentialId: string;
  /** Makes the passkey, for a page at `origin`. */
  readonly create: (
    options: CreationOptions,
    origin: string,
  ) => Promise<Record<string, unknown>>;
  /**
   * Signs a challenge, for a page at `origin`. `spoil` signs something
   * else, as a wrong key would.
   */
  readonly get: (
    options: RequestOptions,
    origin: string,
    spoil?: { readonly signature: boolean },
  ) => Promise<Record<string, unknown>>;
}

/** A new authenticator, with a key of its own and no passkey yet. */
export const make = async (): Promise<Authenticator> => {
  const keys = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const credential = crypto.getRandomValues(new Uint8Array(16));
  const credentialId = b64url(credential);
  let counter = 0;
  let rpId = "localhost";
  let userHandle = "";

  const clientData = (type: string, challenge: string, origin: string) =>
    new TextEncoder().encode(
      JSON.stringify({ type, challenge, origin, crossOrigin: false }),
    );

  const authenticatorData = (flagBits: number, attested?: Uint8Array) =>
    concat(
      sha256(rpId),
      Uint8Array.of(flagBits),
      Uint8Array.of(
        (counter >>> 24) & 0xff,
        (counter >>> 16) & 0xff,
        (counter >>> 8) & 0xff,
        counter & 0xff,
      ),
      attested ?? new Uint8Array(),
    );

  return {
    credentialId,
    create: async (options, origin) => {
      rpId = options.rp.id ?? "localhost";
      userHandle = options.user.id;
      const raw = new Uint8Array(
        await crypto.subtle.exportKey("raw", keys.publicKey),
      );
      const publicKey = cbor([
        [1, 2], // kty: EC2
        [3, -7], // alg: ES256
        [-1, 1], // crv: P-256
        [-2, raw.slice(1, 33)],
        [-3, raw.slice(33, 65)],
      ]);
      const attested = concat(
        new Uint8Array(16), // AAGUID: none, as without attestation
        Uint8Array.of(credential.length >> 8, credential.length & 0xff),
        credential,
        publicKey,
      );
      const authData = authenticatorData(
        flags.userPresent | flags.userVerified | flags.attested,
        attested,
      );
      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        response: {
          clientDataJSON: b64url(
            clientData("webauthn.create", options.challenge, origin),
          ),
          attestationObject: b64url(
            cbor([
              ["fmt", "none"],
              ["attStmt", []],
              ["authData", authData],
            ]),
          ),
          transports: ["internal"],
        },
        clientExtensionResults: {},
        authenticatorAttachment: "platform",
      };
    },
    get: async (options, origin, spoil) => {
      counter += 1;
      const data = clientData("webauthn.get", options.challenge, origin);
      const authData = authenticatorData(
        flags.userPresent | flags.userVerified,
      );
      const signed = concat(authData, sha256(data));
      const signature = new Uint8Array(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          keys.privateKey,
          spoil?.signature ? sha256(signed) : signed,
        ),
      );
      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        response: {
          clientDataJSON: b64url(data),
          authenticatorData: b64url(authData),
          signature: b64url(der(signature)),
          userHandle: userHandle === "" ? undefined : userHandle,
        },
        clientExtensionResults: {},
        authenticatorAttachment: "platform",
      };
    },
  };
};

/** What a request answered, as a test reads it. */
export interface Answer {
  readonly status: number;
  readonly text: string;
  readonly body: unknown;
  /** The cookies it set, as a `Cookie` header would carry them back. */
  readonly cookie: string;
}

/** Whether an answer set a session cookie. */
export const setsSession = (answer: Answer): boolean =>
  answer.cookie.includes("session_token=");

/** One request, as a browser's script sends it. */
export const send = async (
  url: string,
  init: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly json?: object;
  } = {},
): Promise<Answer> => {
  const headers = new Headers(init.headers);
  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(url, {
    method: init.method ?? (init.json === undefined ? "GET" : "POST"),
    headers,
    redirect: "manual",
    ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return {
    status: response.status,
    text,
    body,
    cookie: response.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0] ?? "")
      .filter((pair) => !pair.endsWith("="))
      .join("; "),
  };
};

/** Two `Cookie` headers as one. */
export const cookies = (...headers: ReadonlyArray<string>): string =>
  headers.filter((header) => header !== "").join("; ");

/**
 * Adds a passkey to the account `cookie` is signed in to, from a page at
 * `origin` (the dashboard's): asks for the options, has the authenticator
 * make the passkey, and gives it back with `name`. Both calls go to
 * `origin`, which passes them on, as the dashboard's would.
 */
export const add = async (
  authenticator: Authenticator,
  input: {
    readonly origin: string;
    readonly cookie: string;
    readonly name?: string;
    readonly headers?: Record<string, string>;
  },
): Promise<{ readonly options: Answer; readonly added: Answer }> => {
  const options = await send(
    `${input.origin}/api/auth/passkey/generate-register-options`,
    { headers: { cookie: input.cookie, ...input.headers } },
  );
  if (options.status !== 200) {
    return { options, added: options };
  }
  const response = await authenticator.create(
    options.body as CreationOptions,
    input.origin,
  );
  const added = await send(
    `${input.origin}/api/auth/passkey/verify-registration`,
    {
      headers: {
        cookie: cookies(input.cookie, options.cookie),
        origin: input.origin,
        ...input.headers,
      },
      json: {
        response,
        ...(input.name === undefined ? {} : { name: input.name }),
      },
    },
  );
  return { options, added };
};

/**
 * Signs in with the authenticator's passkey through `origin`: asks for a
 * challenge, has it signed for a page at `page` (the origin itself, unless
 * a test says another), and answers it. What was sent is given back too,
 * so a test can send it again.
 */
export const signIn = async (
  authenticator: Authenticator,
  input: {
    readonly origin: string;
    readonly page?: string;
    readonly spoil?: { readonly signature: boolean };
    readonly headers?: Record<string, string>;
  },
): Promise<{
  readonly challenge: Answer;
  readonly answer: Answer;
  readonly sent: { readonly cookie: string; readonly response: object };
}> => {
  const challenge = await send(
    `${input.origin}/api/auth/passkey/generate-authenticate-options`,
    { headers: { ...input.headers } },
  );
  if (challenge.status !== 200) {
    return {
      challenge,
      answer: challenge,
      sent: { cookie: "", response: {} },
    };
  }
  const response = await authenticator.get(
    challenge.body as RequestOptions,
    input.page ?? input.origin,
    input.spoil,
  );
  const sent = { cookie: challenge.cookie, response };
  const answer = await answerWith(input.origin, sent, input.headers);
  return { challenge, answer, sent };
};

/** Sends a signed challenge to `origin`, as the second call of a sign-in. */
export const answerWith = (
  origin: string,
  sent: { readonly cookie: string; readonly response: object },
  headers: Record<string, string> = {},
): Promise<Answer> =>
  send(`${origin}/api/auth/passkey/verify-authentication`, {
    headers: { cookie: sent.cookie, origin, ...headers },
    json: { response: sent.response },
  });
