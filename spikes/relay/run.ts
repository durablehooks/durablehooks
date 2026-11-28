/**
 * The relay spike, run end to end: `bun spikes/relay/run.ts`.
 *
 * It starts `alchemy dev spikes/relay/alchemy.run.ts` on a stage and ports
 * of its own, a local app standing in for the developer's, and a TCP proxy
 * it can cut. Then it runs one scenario per question in the spike's brief
 * (see `README.md`), each against an object of its own, and prints what it
 * saw with the numbers. At the end, however it ends, it stops the process
 * tree it started and removes what its stages left in `.alchemy/`.
 *
 * Verdicts: PASS and FAIL are for what the design needs to hold; FINDING is
 * an observation the design should take into account; a scenario that
 * cannot be made to work is reported, not hidden. The exit code is non-zero
 * when any scenario FAILs.
 *
 * Waits are for conditions (a line, a frame, an app request) except where
 * the thing under test is time itself: waiting out hibernation, and
 * watching for something that should not happen.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunSocket from "@effect/platform-bun/BunSocket";
import {
  Clock,
  Duration,
  Effect,
  Exit,
  Fiber,
  Random,
  Schema,
  Scope,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as Socket from "effect/socket/Socket";
import {
  type AppRequest,
  type DevStack,
  freePort,
  listening,
  makeRecorder,
  type Proxy,
  type Recorder,
  root,
  sha256,
  startApp,
  startDevStack,
  startProxy,
} from "./Harness.ts";
import * as Listener from "./Listener.ts";
import { type ListenerEvent, makeHandle } from "./Listener.ts";
import { CloseCode, DownFrame, ListenerId, Take } from "./Protocol.ts";
import { spikeToken } from "./RelayEdge.ts";
import { Presence, Stats } from "./RelayObject.ts";
import * as StageFiles from "./StageFiles.ts";

// ---------------------------------------------------------------------------
// The report.

type Verdict = "PASS" | "FAIL" | "FINDING" | "SKIPPED";
interface Result {
  readonly number: string;
  readonly title: string;
  verdict: Verdict;
  readonly lines: Array<string>;
}
const results: Array<Result> = [];

const say = (line: string) => Effect.sync(() => console.log(line));

// ---------------------------------------------------------------------------
// Talking to the edge Worker.

let edgeUrl = "";
const decodeStats = Schema.decodeUnknownSync(Schema.toCodecJson(Stats));
const decodePresence = Schema.decodeUnknownSync(Schema.toCodecJson(Presence));

const call = (
  method: "GET" | "POST",
  path: string,
  body?: Uint8Array,
  contentType = "application/octet-stream",
) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    let request = HttpClientRequest.make(method)(`${edgeUrl}${path}`);
    if (body !== undefined) {
      request = HttpClientRequest.bodyUint8Array(request, body, contentType);
    }
    const response = yield* http.execute(request);
    return { status: response.status, json: yield* response.json };
  }).pipe(Effect.provide(FetchHttpClient.layer), Effect.orDie);

const stats = (name: string) =>
  Effect.map(call("GET", `/stats/${name}`), ({ json }) => decodeStats(json));
const presence = (name: string) =>
  Effect.map(call("GET", `/presence/${name}`), ({ json }) =>
    decodePresence(json),
  );
const DeliveryAccepted = Schema.Struct({ deliveryId: Schema.String });
const post = (name: string, to: string, body = "hello") =>
  Effect.map(
    call(
      "POST",
      `/in/${name}?to=${encodeURIComponent(to)}`,
      new TextEncoder().encode(body),
      "text/plain",
    ),
    ({ json }) => Schema.decodeUnknownSync(DeliveryAccepted)(json).deliveryId,
  );
const postBytes = (name: string, to: string, body: Uint8Array) =>
  Effect.map(
    call("POST", `/in/${name}?to=${encodeURIComponent(to)}`, body),
    ({ json }) => Schema.decodeUnknownSync(DeliveryAccepted)(json).deliveryId,
  );
const admin = (name: string, action: string, query: string) =>
  call("POST", `/admin/${name}/${action}?${query}`);

// ---------------------------------------------------------------------------
// Listeners.

let run = "";
const name = (scenario: string) => `${scenario}-${run}`;
let listenerCount = 0;
const newListenerId = (label: string) =>
  ListenerId.make(`lsn_${label}${run}${++listenerCount}`);

interface Running {
  readonly id: ListenerId;
  readonly events: Recorder<ListenerEvent>;
  readonly handle: Listener.ListenerHandle;
  readonly fiber: Fiber.Fiber<string, unknown>;
}

const listen = (
  object: string,
  options: Partial<Listener.ListenerOptions> & { readonly via?: number } = {},
) =>
  Effect.gen(function* () {
    const events = makeRecorder<ListenerEvent>();
    const handle = makeHandle();
    const id = options.listenerId ?? newListenerId("x");
    const base =
      options.via === undefined
        ? edgeUrl.replace(/^http/, "ws")
        : `ws://127.0.0.1:${options.via}`;
    const fiber = yield* Listener.run(
      {
        ...Listener.defaults,
        heartbeatMillis: 0,
        backoffBaseMillis: 500,
        backoffMaxMillis: 4_000,
        token: spikeToken,
        machine: "spike-machine",
        ...options,
        listenerId: id,
        url: `${base}/relay/${object}`,
      },
      handle,
      (event) => Effect.sync(() => events.push(event)),
    ).pipe(Effect.forkScoped);
    return { id, events, handle, fiber } satisfies Running;
  });

const is =
  <Tag extends ListenerEvent["_tag"]>(tag: Tag) =>
  (event: ListenerEvent): event is Extract<ListenerEvent, { _tag: Tag }> =>
    event._tag === tag;
const frame =
  (
    tag: string,
    test: (frame: Record<string, unknown>) => boolean = () => true,
  ) =>
  (event: ListenerEvent) =>
    event._tag === "Frame" &&
    event.frame._tag === tag &&
    test(event.frame as unknown as Record<string, unknown>);
const settled = (deliveryId: string) =>
  frame("Settled", (value) => value["deliveryId"] === deliveryId);

const welcomed = (listener: Running, from = 0, timeoutMillis = 15_000) =>
  Effect.map(
    listener.events.waitUntil("Welcome", frame("Welcome"), {
      from,
      timeoutMillis,
    }),
    (event) => ({
      ...event,
      boots: Number(
        (event as unknown as { frame: { boots: number } }).frame.boots,
      ),
    }),
  );

/** Waits out time on purpose: the duration is what is under test. */
const idle = (millis: number) => Effect.sleep(Duration.millis(millis));

const now = Clock.currentTimeMillis;

// ---------------------------------------------------------------------------
// Scenarios.

let app: Effect.Success<typeof startApp>;
let stack: DevStack;
let proxy: Proxy;

const scenario = (
  number: string,
  title: string,
  body: (lines: Array<string>) => Effect.Effect<Verdict, unknown, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const result: Result = { number, title, verdict: "FAIL", lines: [] };
    results.push(result);
    yield* say(`\n--- ${number}. ${title}`);
    const started = yield* now;
    const exit = yield* Effect.exit(Effect.scoped(body(result.lines)));
    if (Exit.isSuccess(exit)) {
      result.verdict = exit.value;
    } else {
      result.verdict = "FAIL";
      result.lines.push(
        `error: ${String(Exit.isFailure(exit) ? exit.cause : "")}`.slice(
          0,
          2000,
        ),
      );
    }
    result.lines.push(
      `(took ${(((yield* now) - started) / 1000).toFixed(1)} s)`,
    );
    for (const line of result.lines) yield* say(`    ${line}`);
    yield* say(`    => ${result.verdict}`);
  });

const ms = (value: number) => `${Math.round(value)} ms`;

const s1 = scenario(
  "1+3",
  "Upgrade across Workers, and Welcome sent from inside fetch",
  (lines) =>
    Effect.gen(function* () {
      const object = name("s1");
      const listener = yield* listen(object);
      const connecting = yield* listener.events.waitUntil(
        "Connecting",
        is("Connecting"),
        { timeoutMillis: 5_000 },
      );
      const opened = yield* listener.events.waitUntil("Opened", is("Opened"), {
        timeoutMillis: 15_000,
      });
      const welcome = yield* welcomed(listener);
      const firstFrame = listener.events.items.find(
        (event) => event._tag === "Frame",
      );
      lines.push(
        `edge Worker -> RelayObject.from(RelayHost).getByName().fetch(request): open after ${ms(opened.at - connecting.at)}, Welcome ${ms(welcome.at - opened.at)} after open`,
        `first frame on the socket: ${firstFrame?._tag === "Frame" ? firstFrame.frame._tag : "none"} (boots ${welcome.boots})`,
      );
      const seen = yield* presence(object);
      const socket = seen.listeners[0];
      lines.push(
        `typed RPC on the same object (presence): ${seen.listeners.length} listener socket(s), tags ${JSON.stringify(socket?.tags)}, attachment ${JSON.stringify(socket?.attachment)}`,
      );
      const ok =
        firstFrame?._tag === "Frame" &&
        firstFrame.frame._tag === "Welcome" &&
        socket?.attachment?.principal === "spike-user";
      return ok ? "PASS" : "FAIL";
    }),
);

/** One open with Effect's socket, to see what a refused upgrade looks like. */
const tryOpen = (url: string, token: string | undefined) =>
  Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(url, {
      headers:
        token === undefined ? undefined : { authorization: `Bearer ${token}` },
      openTimeout: Duration.seconds(5),
    });
    yield* Socket.readerString(socket);
    return "opened";
  }).pipe(
    Effect.scoped,
    Effect.provide(BunSocket.layerWebSocketConstructor),
    Effect.catch((error) =>
      Effect.succeed(
        error.reason._tag === "SocketOpenError"
          ? `SocketOpenError(${error.reason.kind}): ${
              error.reason.cause instanceof Error
                ? error.reason.cause.message
                : String(
                    (error.reason.cause as { message?: unknown } | undefined)
                      ?.message ?? error.reason.cause,
                  )
            }`
          : `${error.reason._tag}: ${error.message}`,
      ),
    ),
  );

const s2 = scenario("2", "Credentials on the upgrade", (lines) =>
  Effect.gen(function* () {
    const object = name("s2");
    const query = `?protocol=1&listener=lsn_cred${run}&machine=cred`;
    const ws = `${edgeUrl.replace(/^http/, "ws")}/relay/${object}${query}`;
    const none = yield* tryOpen(ws, undefined);
    const forbidden = yield* tryOpen(ws, "forbidden");
    const deadPort = yield* freePort;
    const network = yield* tryOpen(
      `ws://127.0.0.1:${deadPort}/relay/x${query}`,
      spikeToken,
    );
    lines.push(
      `no token        -> ${none}`,
      `token forbidden -> ${forbidden}`,
      `nothing there   -> ${network}`,
    );
    const before = yield* stats(object);
    lines.push(
      `object woken by the refused upgrades: ${before.events.filter((event) => event.kind === "connect").length === 0 ? "no (no connect event)" : "yes"}`,
    );

    // A raw Bun WebSocket that tries to claim a principal of its own.
    const raw = new WebSocket(ws, {
      headers: {
        authorization: `Bearer ${spikeToken}`,
        "x-relay-principal": "evil",
      },
    } as unknown as string[]);
    const first = yield* Effect.callback<string>((resume) => {
      raw.addEventListener(
        "message",
        (event) => resume(Effect.succeed(String(event.data))),
        { once: true },
      );
    }).pipe(Effect.timeout(Duration.seconds(10)));
    const seen = yield* presence(object);
    raw.close();
    const principal = seen.listeners[0]?.attachment?.principal;
    lines.push(
      `Authorization reached the edge Worker through Effect's Socket.makeWebSocket on Bun: ${none !== forbidden ? "yes (401/403 differ)" : "unclear"}`,
      `with the client sending x-relay-principal: evil, the object saw principal "${principal}" (first frame ${Schema.decodeUnknownSync(DownFrame)(first)._tag})`,
    );
    const distinguishable =
      none.includes("401") &&
      forbidden.includes("403") &&
      !network.includes("401");
    lines.push(
      distinguishable
        ? "the client can tell 401 from 403 from a network failure, but only from the text of Bun's error event (Effect gives SocketOpenError kind Unknown for all three)"
        : "the client cannot tell the refusals apart",
    );
    return principal === "spike-user"
      ? distinguishable
        ? "PASS"
        : "FINDING"
      : "FAIL";
  }),
);

const s4 = scenario("4", "The delivery loop", (lines) =>
  Effect.gen(function* () {
    const object = name("s4");
    const listener = yield* listen(object);
    yield* welcomed(listener);
    const outcomes: Array<boolean> = [];

    const deliver = (label: string, to: string, body?: Uint8Array) =>
      Effect.gen(function* () {
        const started = yield* now;
        const from = listener.events.items.length;
        const id =
          body === undefined
            ? yield* post(object, to, `body of ${label}`)
            : yield* postBytes(object, to, body);
        const posted = yield* now;
        const done = yield* listener.events.waitUntil(
          `Settled ${id}`,
          settled(id),
          { from, timeoutMillis: 60_000 },
        );
        const record = (yield* stats(object)).deliveries.find(
          (delivery) => delivery.id === id,
        );
        return { id, started, posted, done, record };
      });

    // 200
    const ok = yield* deliver("ok", `${app.url}/ok`);
    const okRequest = app.requests.items.find(
      (request) => request.deliveryId === ok.id && request.phase === "end",
    );
    lines.push(
      `200: POST /in -> Settled in ${ms(ok.done.at - ok.started)}; app saw delivery id header ${okRequest?.deliveryId === ok.id}, body intact ${okRequest?.bodySha256 === sha256(new TextEncoder().encode("body of ok"))}; stats ${ok.record?.status}, attempts ${ok.record?.attempts}, ${ok.record?.lastOutcome}`,
    );
    outcomes.push(
      ok.record?.status === "delivered" && ok.record.attempts === 1,
    );

    const fail = yield* deliver("fail", `${app.url}/fail`);
    lines.push(
      `500: stats ${fail.record?.status}, ${fail.record?.lastOutcome}`,
    );
    outcomes.push(
      fail.record?.status === "failed" &&
        (fail.record.lastOutcome ?? "").includes("500"),
    );

    const deadPort = yield* freePort;
    const gone = yield* deliver("gone", `http://127.0.0.1:${deadPort}/`);
    lines.push(
      `connection refused: stats ${gone.record?.status}, ${gone.record?.lastOutcome}`,
    );
    outcomes.push(
      gone.record?.status === "failed" &&
        (gone.record.lastOutcome ?? "").includes("Unreachable"),
    );

    // 5 MiB of random bytes, which base64 makes about 6.7 MiB in the frame.
    const big = new Uint8Array(5 * 1024 * 1024);
    for (let offset = 0; offset < big.length; offset += 65_536) {
      crypto.getRandomValues(big.subarray(offset, offset + 65_536));
    }
    const large = yield* deliver("5 MiB", `${app.url}/ok?big`, big);
    const bigRequest = app.requests.items.find(
      (request) => request.deliveryId === large.id && request.phase === "end",
    );
    const frameBytes = Math.ceil(big.length / 3) * 4;
    lines.push(
      `5 MiB body (${big.length} bytes; the Job frame carries ~${(frameBytes / 1024 / 1024).toFixed(2)} MiB of base64): stored in ${ms(large.posted - large.started)}, Settled ${ms(large.done.at - large.posted)} later; app got ${bigRequest?.bodyBytes} bytes, identical ${bigRequest?.bodySha256 === sha256(big)}; stats ${large.record?.status}, stored body ${large.record?.bodyBytes} bytes`,
    );
    outcomes.push(
      large.record?.status === "delivered" &&
        bigRequest?.bodySha256 === sha256(big),
    );
    return outcomes.every(Boolean) ? "PASS" : "FAIL";
  }),
);

const s5 = scenario("5", "Backlog handed over oldest first", (lines) =>
  Effect.gen(function* () {
    const object = name("s5");
    const ids: Array<string> = [];
    for (const n of [1, 2, 3])
      ids.push(yield* post(object, `${app.url}/ok?n=${n}`));
    const from = app.requests.items.length;
    const listener = yield* listen(object);
    yield* welcomed(listener);
    for (const id of ids) {
      yield* listener.events.waitUntil(`Settled ${id}`, settled(id), {
        timeoutMillis: 20_000,
      });
    }
    const order = app.requests.items
      .slice(from)
      .filter(
        (request) =>
          request.phase === "start" && ids.includes(request.deliveryId ?? ""),
      )
      .map((request) => request.deliveryId);
    lines.push(
      `created while nobody listened: ${ids.join(", ")}`,
      `sent to the app in the order: ${order.join(", ")}`,
    );
    return JSON.stringify(order) === JSON.stringify(ids) ? "PASS" : "FAIL";
  }),
);

const s6 = scenario("6", "Hibernation with a socket open", (lines) =>
  Effect.gen(function* () {
    const object = name("s6");
    const listener = yield* listen(object, { heartbeatMillis: 0 });
    const welcome = yield* welcomed(listener);
    const socket = listener.handle.raw;
    yield* admin(object, "remember", "marker=before-sleep");
    const memoryBefore = (yield* stats(object)).memory.marker;
    lines.push(
      `connected, boots ${welcome.boots}; in-memory marker set: ${memoryBefore}`,
    );
    let boots = (yield* stats(object)).boots;
    let firstEviction: number | undefined;
    let longestAwake = 0;
    let afterEviction: Stats | undefined;
    for (const seconds of [5, 8, 9, 10, 12, 20]) {
      yield* idle(seconds * 1000);
      const sameSocket =
        listener.handle.raw === socket && listener.handle.sockets === 1;
      const open = listener.handle.raw?.readyState === 1;
      const from = listener.events.items.length;
      const send = listener.handle.send;
      if (send === undefined) {
        lines.push(`after ${seconds} s idle: the listener has no connection`);
        return "FAIL";
      }
      yield* send(new Take({}));
      yield* listener.events.waitUntil("Nothing", frame("Nothing"), {
        from,
        timeoutMillis: 10_000,
      });
      const after = yield* stats(object);
      const evicted = after.boots > boots;
      lines.push(
        `after ${seconds} s idle: client socket same object ${sameSocket}, readyState OPEN ${open}; a Take woke it: boots ${boots} -> ${after.boots} (${evicted ? "evicted" : "stayed in memory"})`,
      );
      if (evicted && firstEviction === undefined) {
        firstEviction = seconds;
        afterEviction = after;
      }
      if (!evicted) longestAwake = Math.max(longestAwake, seconds);
      boots = after.boots;
    }
    if (afterEviction === undefined) {
      lines.push("the object was never evicted locally with a socket open");
      return "FINDING";
    }
    const boot = [...afterEviction.events]
      .reverse()
      .find((event) => event.kind === "boot");
    const seen = yield* presence(object);
    lines.push(
      `eviction: first seen after ${firstEviction} s idle; stayed in memory at ${longestAwake === 0 ? "no tested idle" : `${longestAwake} s`}`,
      `after the wake: in-memory marker ${JSON.stringify(afterEviction.memory.marker)} (was "before-sleep")`,
      `the constructor, on waking, found: ${boot?.detail}`,
      `presence after the wake: tags ${JSON.stringify(seen.listeners[0]?.tags)}, attachment ${JSON.stringify(seen.listeners[0]?.attachment)}`,
    );
    return afterEviction.memory.marker === null &&
      seen.listeners[0]?.attachment !== null
      ? "PASS"
      : "FAIL";
  }),
);

const s7 = scenario("7", "Auto-response heartbeat", (lines) =>
  Effect.gen(function* () {
    const object = name("s7");
    const listener = yield* listen(object, {
      heartbeatMillis: 1_500,
      pongTimeoutMillis: 3_000,
    });
    const welcome = yield* welcomed(listener);
    const from = listener.events.items.length;
    // Pings every 1.5 s, for longer than an idle object lasts.
    yield* idle(25_000);
    const pongs = listener.events.items
      .slice(from)
      .filter((event) => event._tag === "Pong");
    const lost = listener.events.items
      .slice(from)
      .filter((event) => event._tag === "HeartbeatLost").length;
    const lastPong = pongs.at(-1)?.at ?? 0;
    const seen = yield* presence(object);
    const after = yield* stats(object);
    const lastPing = seen.listeners[0]?.lastPing ?? null;
    lines.push(
      `25 s of pings every 1.5 s with the auto-response on: ${pongs.length} pongs, ${lost} lost; pings that reached webSocketMessage: ${after.pingsInHandler}`,
      `boots ${welcome.boots} at Welcome, ${seen.boots} when presence was asked after the pings (${seen.boots === welcome.boots ? "never evicted: pings kept it in memory" : seen.boots === welcome.boots + 1 ? "evicted once while pinged, not woken by pings" : "woken repeatedly"})`,
      `getWebSocketAutoResponseTimestamp read after that: ${lastPing === null ? "null" : `${ms(lastPong - lastPing)} before the listener saw its last pong`}; online ${seen.listeners[0]?.online}`,
    );

    // The same with the auto-response off, for contrast.
    yield* admin(object, "autoresponse", "on=false");
    const bootsOff = (yield* stats(object)).boots;
    const fromOff = listener.events.items.length;
    yield* idle(25_000);
    const pongsOff = listener.events.items
      .slice(fromOff)
      .filter((event) => event._tag === "Pong").length;
    const afterOff = yield* stats(object);
    const lastPingOff =
      (yield* presence(object)).listeners[0]?.lastPing ?? null;
    lines.push(
      `auto-response off, 25 s more: ${pongsOff} pongs (answered by the handler), pings in the handler ${afterOff.pingsInHandler - after.pingsInHandler}, boots ${bootsOff} -> ${afterOff.boots}; auto-response timestamp now ${lastPingOff === null ? "null" : `unchanged ${lastPingOff === lastPing}`}`,
    );
    yield* admin(object, "autoresponse", "on=true");
    return after.pingsInHandler === 0 &&
      pongs.length > 10 &&
      lost === 0 &&
      lastPing !== null
      ? "PASS"
      : "FAIL";
  }),
);

const s8 = scenario("8", "Alarm while asleep with a socket open", (lines) =>
  Effect.gen(function* () {
    const object = name("s8");
    const listener = yield* listen(object, { heartbeatMillis: 0 });
    const welcome = yield* welcomed(listener);
    const from = listener.events.items.length;
    const set = yield* now;
    const { json } = yield* admin(object, "alarm", "ms=20000");
    const nudged = yield* listener.events.waitUntil(
      "Waiting from the alarm",
      frame("Waiting", (value) => value["cause"] === "alarm"),
      { from, timeoutMillis: 60_000 },
    );
    const bootsInFrame = Number(
      (nudged as unknown as { frame: { boots: number } }).frame.boots,
    );
    lines.push(
      `alarm set for 20 s out (${JSON.stringify(json)}); Waiting{cause: alarm} arrived ${ms(nudged.at - set)} later`,
      `boots ${welcome.boots} at Welcome, ${bootsInFrame} in the alarm's frame (${bootsInFrame > welcome.boots ? "the alarm woke an evicted object" : "the object had not been evicted"})`,
    );
    return bootsInFrame > welcome.boots ? "PASS" : "FINDING";
  }),
);

const s9a = scenario(
  "9a",
  "Reconnect after the object closes the socket",
  (lines) =>
    Effect.gen(function* () {
      const object = name("s9a");
      const listener = yield* listen(object);
      yield* welcomed(listener);
      let ok = true;
      for (const code of [1000, CloseCode.aged]) {
        const from = listener.events.items.length;
        const asked = yield* now;
        yield* admin(object, "close", `code=${code}&reason=spike`);
        const closed = yield* listener.events.waitUntil(
          "Closed",
          is("Closed"),
          { from, timeoutMillis: 10_000 },
        );
        const again = yield* welcomed(listener, from, 20_000);
        const seen = yield* presence(object);
        const sameId = seen.listeners[0]?.attachment?.listener === listener.id;
        lines.push(
          `object closed with ${code}: listener saw close ${(closed as { code: number }).code} after ${ms(closed.at - asked)}, welcomed again ${ms(again.at - closed.at)} after that, same listener id ${sameId}`,
        );
        ok = ok && sameId && (closed as { code: number }).code === code;
      }
      const id = yield* post(object, `${app.url}/ok`);
      yield* listener.events.waitUntil("Settled", settled(id), {
        timeoutMillis: 15_000,
      });
      lines.push("a delivery after the reconnects was Settled");
      return ok ? "PASS" : "FAIL";
    }),
);

const objectEvents = (object: string, after: number) =>
  Effect.map(stats(object), (seen) =>
    seen.events
      .filter((event) => event.at >= after && event.kind !== "boot")
      .map((event) => `${event.kind} ${event.detail}`),
  );

const s9b = scenario(
  "9b",
  "Reconnect after a dead connection (severed, blackholed)",
  (lines) =>
    Effect.gen(function* () {
      const object = name("s9b");
      const listener = yield* listen(object, {
        via: proxy.port,
        heartbeatMillis: 2_000,
        pongTimeoutMillis: 2_000,
      });
      yield* welcomed(listener);

      let from = listener.events.items.length;
      const cut = yield* now;
      const severed = proxy.sever();
      const closed = yield* listener.events.waitUntil("Closed", is("Closed"), {
        from,
        timeoutMillis: 15_000,
      });
      const back = yield* welcomed(listener, from, 20_000);
      lines.push(
        `severed ${severed} connection(s): listener saw close ${(closed as { code: number }).code} after ${ms(closed.at - cut)}, welcomed again ${ms(back.at - cut)} after the cut`,
      );
      // The object finds out on its own time: give it a moment to say.
      yield* idle(3_000);
      lines.push(
        `object saw: ${(yield* objectEvents(object, cut)).join(" | ")}`,
      );

      from = listener.events.items.length;
      const holed = yield* now;
      const blackholed = proxy.blackhole();
      const lost = yield* listener.events.waitUntil(
        "HeartbeatLost",
        is("HeartbeatLost"),
        { from, timeoutMillis: 20_000 },
      );
      const again = yield* welcomed(listener, from, 20_000);
      lines.push(
        `blackholed ${blackholed} connection(s) (heartbeat 2 s, pong within 2 s): heartbeat noticed after ${ms(lost.at - holed)}, welcomed again ${ms(again.at - holed)} after the blackhole`,
      );
      yield* idle(3_000);
      lines.push(
        `object saw: ${(yield* objectEvents(object, holed)).join(" | ")}`,
      );
      const seen = yield* presence(object);
      lines.push(
        `listener sockets the object holds now: ${seen.listeners.length}, readyStates ${JSON.stringify(seen.listeners.map((socket) => socket.readyState))}, online ${JSON.stringify(seen.listeners.map((socket) => socket.online))}`,
      );
      proxy.sever();
      return (closed as { code: number }).code !== 0 ? "PASS" : "FAIL";
    }),
);

const s10 = scenario("10", "A request in flight across a drop", (lines) =>
  Effect.gen(function* () {
    const object = name("s10");
    const listener = yield* listen(object, {
      via: proxy.port,
      heartbeatMillis: 2_000,
      pongTimeoutMillis: 2_000,
    });
    yield* welcomed(listener);
    const fromApp = app.requests.items.length;
    const id = yield* post(object, `${app.url}/slow?ms=3000`);
    const started = yield* app.requests.waitUntil(
      "the slow request to start",
      (request: AppRequest) =>
        request.deliveryId === id && request.phase === "start",
      { from: fromApp, timeoutMillis: 10_000 },
    );
    const from = listener.events.items.length;
    proxy.sever();
    const cut = yield* now;
    const back = yield* welcomed(listener, from, 20_000);
    const done = yield* listener.events.waitUntil("Settled", settled(id), {
      from,
      timeoutMillis: 20_000,
    });
    const sent = listener.events.items.find(
      (event) => event._tag === "Sent" && event.deliveryId === id,
    );
    const record = (yield* stats(object)).deliveries.find(
      (delivery) => delivery.id === id,
    );
    const madeTimes = app.requests.items
      .slice(fromApp)
      .filter(
        (request) => request.deliveryId === id && request.phase === "end",
      ).length;
    lines.push(
      `cut the connection ${ms(cut - started.at)} into a 3 s request; welcomed again ${ms(back.at - cut)} later`,
      `the request finished and its Outcome was ${sent?._tag === "Sent" && sent.connected ? "sent at once on the new connection" : "kept and sent on Welcome"}; Settled ${ms(done.at - cut)} after the cut`,
      `recorded: status ${record?.status}, attempts ${record?.attempts}, outcomes ignored as repeats ${record?.ignoredOutcomes}; the app was called ${madeTimes} time(s)`,
    );
    return record?.status === "delivered" &&
      record.attempts === 1 &&
      madeTimes === 1
      ? "PASS"
      : "FAIL";
  }),
);

const s11 = scenario(
  "11",
  "Takeover by a second listener, and a quiet replace",
  (lines) =>
    Effect.gen(function* () {
      const object = name("s11");
      const desk = yield* listen(object, {
        machine: "desk",
        listenerId: newListenerId("desk"),
      });
      yield* welcomed(desk);
      const laptop = yield* listen(object, {
        machine: "laptop",
        listenerId: newListenerId("laptop"),
      });
      yield* welcomed(laptop);
      const superseded = yield* desk.events.waitUntil(
        "Superseded",
        frame("Superseded"),
        { timeoutMillis: 10_000 },
      );
      const closed = yield* desk.events.waitUntil("Closed", is("Closed"), {
        timeoutMillis: 10_000,
      });
      const stopped = yield* desk.events.waitUntil("Stopped", is("Stopped"), {
        timeoutMillis: 10_000,
      });
      const reason = yield* Fiber.join(desk.fiber).pipe(
        Effect.timeout(Duration.seconds(5)),
      );
      const fromDesk = desk.events.items.length;
      // Watching for something that must not happen: the desk coming back.
      yield* idle(3_000);
      const deskAgain = desk.events.items
        .slice(fromDesk)
        .filter((event) => event._tag === "Connecting").length;
      const id = yield* post(object, `${app.url}/ok`);
      yield* laptop.events.waitUntil("Settled", settled(id), {
        timeoutMillis: 15_000,
      });
      lines.push(
        `desk got ${(superseded as { frame: { _tag: string; machine: string } }).frame._tag}{machine: ${(superseded as { frame: { machine: string } }).frame.machine}}, then close ${(closed as { code: number }).code}, and stopped (${reason}); reconnect attempts after: ${deskAgain}`,
        `laptop took the next delivery (${id})`,
        `stopped event: ${(stopped as { reason: string }).reason}`,
      );

      // Same identifier: a raw socket claiming to be the laptop's listener.
      const fromLaptop = laptop.events.items.length;
      const query = `?protocol=1&listener=${laptop.id}&machine=laptop`;
      const raw = new WebSocket(
        `${edgeUrl.replace(/^http/, "ws")}/relay/${object}${query}`,
        {
          headers: { authorization: `Bearer ${spikeToken}` },
        } as unknown as string[],
      );
      const rawFrames: Array<string> = [];
      raw.addEventListener("message", (event) =>
        rawFrames.push(String(event.data)),
      );
      const rawClosed = yield* Effect.callback<number>((resume) => {
        raw.addEventListener(
          "close",
          (event) => resume(Effect.succeed(event.code)),
          { once: true },
        );
      }).pipe(Effect.timeout(Duration.seconds(20)));
      const laptopClosed = laptop.events.items
        .slice(fromLaptop)
        .find((event) => event._tag === "Closed");
      const laptopStopped = laptop.events.items
        .slice(fromLaptop)
        .some((event) => event._tag === "Stopped");
      yield* welcomed(laptop, fromLaptop, 20_000);
      lines.push(
        `same id from a second socket: the laptop's socket was closed ${laptopClosed?._tag === "Closed" ? laptopClosed.code : "?"} (no Superseded: ${!laptop.events.items.slice(fromLaptop).some(frame("Superseded"))}), it reconnected and in turn replaced the newcomer, which got close ${rawClosed} and frames ${rawFrames.map((text) => Schema.decodeUnknownSync(DownFrame)(text)._tag).join(", ")}; laptop stopped: ${laptopStopped}`,
      );
      const ok =
        (closed as { code: number }).code === CloseCode.superseded &&
        deskAgain === 0 &&
        !laptopStopped &&
        laptopClosed?._tag === "Closed" &&
        laptopClosed.code === CloseCode.replaced;
      return ok ? "PASS" : "FAIL";
    }),
);

const markerFile = join(root, "spikes/relay/ReloadMarker.ts");
const originalMarker = readFileSync(markerFile, "utf8");

const s12 = scenario("12", "What a code reload does to the socket", (lines) =>
  Effect.gen(function* () {
    const object = name("s12");
    const listener = yield* listen(object, {
      heartbeatMillis: 2_000,
      pongTimeoutMillis: 2_000,
    });
    const welcome = yield* welcomed(listener);
    const before = yield* stats(object);
    const from = listener.events.items.length;
    const fromLines = stack.lines.items.length;
    const version = `reload-${run}`;
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        writeFileSync(
          markerFile,
          originalMarker.replace(`"initial"`, `"${version}"`),
        ),
      ),
      () => Effect.sync(() => writeFileSync(markerFile, originalMarker)),
    );
    const changed = yield* now;
    const reloading = yield* stack.lines.waitUntil(
      "Reloading stack",
      ({ line }) => line.includes("Reloading stack"),
      {
        from: fromLines,
        timeoutMillis: 30_000,
      },
    );
    const done = yield* stack.lines.waitUntil(
      "Done after reload",
      ({ line }) => /Done: \d+ succeeded|run failed/.test(line),
      {
        from: reloading.index,
        timeoutMillis: 120_000,
      },
    );
    // Watch the socket for a while after the reload finished.
    yield* idle(8_000);
    const after = listener.events.items.slice(from);
    const closed = after.find((event) => event._tag === "Closed");
    const lost = after.some((event) => event._tag === "HeartbeatLost");
    const rewelcomed = after.find(frame("Welcome"));
    const send = listener.handle.send;
    if (send !== undefined) yield* send(new Take({}));
    const now_ = yield* stats(object);
    lines.push(
      `rewrote ReloadMarker.ts: "Reloading stack" after ${ms(reloading.at - changed)}, "${done.line.trim()}" after ${ms(done.at - changed)}`,
      `the listener's socket: ${closed?._tag === "Closed" ? `closed ${closed.code} "${closed.reason}" ${ms(closed.at - done.at)} after Done` : lost ? "went silent (heartbeat lost)" : "stayed open"}; ${rewelcomed === undefined ? "no new Welcome" : `welcomed again (boots ${(rewelcomed as unknown as { frame: { boots: number } }).frame.boots})`}`,
      `code version in the object: ${before.codeVersion} -> ${now_.codeVersion}; boots ${welcome.boots} -> ${now_.boots}`,
    );
    yield* Effect.sync(() => writeFileSync(markerFile, originalMarker));
    const fromRestore = stack.lines.items.length;
    yield* stack.lines.waitUntil(
      "Done after restoring",
      ({ line }) => /Done: \d+ succeeded|run failed/.test(line),
      {
        from: fromRestore,
        timeoutMillis: 120_000,
      },
    );
    return now_.codeVersion === version && listener.handle.connected
      ? "FINDING"
      : "FAIL";
  }),
);

let stackScope: Scope.Closeable;
let stackOptions: Parameters<typeof startDevStack>[0];
const workers = new Set<string>();

const startStack = Effect.gen(function* () {
  stackScope = yield* Scope.make();
  stack = yield* startDevStack(stackOptions).pipe(Scope.provide(stackScope));
  StageFiles.remember(stack.stage, workers);
  edgeUrl = stack.edgeUrl;
});

const s9c = scenario("9c", "alchemy dev stopped and started again", (lines) =>
  Effect.gen(function* () {
    const object = name("s9c");
    // Pending before the stop: nobody is listening yet.
    const pendingId = yield* post(object, `${app.url}/ok?pending-before-stop`);
    const before = yield* stats(object);
    lines.push(
      `pending before the stop: ${pendingId} (${before.deliveries[0]?.status}); boots ${before.boots}`,
    );

    const stopping = yield* now;
    const stopped = yield* stack.stop;
    yield* Scope.close(stackScope, Exit.void);
    const portsFree =
      !(yield* listening(stackOptions.edgePort)) &&
      !(yield* listening(stackOptions.hostPort));
    lines.push(
      `stopped in ${ms(stopped.millis)} (${stopped.killed} process(es) needed SIGKILL); ports free ${portsFree}`,
    );

    const listener = yield* listen(object, {
      heartbeatMillis: 2_000,
      pongTimeoutMillis: 2_000,
      backoffMaxMillis: 4_000,
    });
    const starting = yield* now;
    yield* startStack;
    const up = yield* now;
    const welcome = yield* welcomed(listener, 0, 60_000);
    const failures = listener.events.items.filter(
      (event) => event._tag === "OpenFailed",
    );
    const attempts = listener.events.items
      .filter((event) => event._tag === "Connecting")
      .map((event) => event.at);
    const gaps = attempts.slice(1).map((at, index) => at - attempts[index]!);
    lines.push(
      `the stack was down ${ms(starting - stopping)} + ${ms(up - starting)} to start again; the listener tried ${attempts.length} time(s), gaps ${gaps.map((gap) => (gap / 1000).toFixed(1)).join(", ")} s`,
      `what a refused connection looked like: ${failures[0]?._tag === "OpenFailed" ? failures[0].message : "(none)"}`,
      `welcomed ${ms(welcome.at - up)} after the stack was ready; boots in Welcome ${welcome.boots} (was ${before.boots}: storage ${welcome.boots > before.boots ? "survived" : "did not survive"})`,
    );
    const pending = yield* listener.events
      .waitUntil("the pending delivery", settled(pendingId), {
        timeoutMillis: 20_000,
      })
      .pipe(Effect.option);
    const afterId = yield* post(object, `${app.url}/ok?after-restart`);
    yield* listener.events.waitUntil(
      "Settled after restart",
      settled(afterId),
      { timeoutMillis: 20_000 },
    );
    lines.push(
      `the delivery pending before the stop: ${pending._tag === "Some" ? "delivered after the restart" : "not delivered"}; one posted after the restart: delivered`,
    );
    return pending._tag === "Some" ? "PASS" : "FINDING";
  }),
);

const InProcessResult = Schema.Struct({
  edgeUrl: Schema.String,
  first: Schema.String,
  welcomedAfter: Schema.Number,
});

const s13 = scenario(
  "13",
  "A WebSocket in the integration layer's runtime",
  (lines) =>
    Effect.gen(function* () {
      const stage = `spike_relay_${run}_inproc`;
      const edgePort = yield* freePort;
      const hostPort = yield* freePort;
      const before = StageFiles.localEntries();
      const child = Bun.spawn(
        [process.execPath, "test", "./spikes/relay/inprocess.ts"],
        {
          cwd: root,
          env: {
            ...process.env,
            RELAY_SPIKE_STAGE: stage,
            RELAY_SPIKE_EDGE_PORT: String(edgePort),
            RELAY_SPIKE_HOST_PORT: String(hostPort),
            NO_COLOR: "1",
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (child.exitCode === null) child.kill("SIGKILL");
          StageFiles.remove(stage);
          StageFiles.removeLocalSince(
            before,
            StageFiles.remember(stack.stage, workers),
          );
        }),
      );
      const [code, out, err] = yield* Effect.promise(() =>
        Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]),
      ).pipe(Effect.timeout(Duration.minutes(4)));
      const text = `${out}\n${err}`;
      const line = text
        .split("\n")
        .find((candidate) => candidate.includes("INPROCESS-RESULT "));
      if (line === undefined) {
        lines.push(
          `bun test exited ${code}; no result line. Tail:`,
          ...text.trim().split("\n").slice(-25),
        );
        return "FAIL";
      }
      const result = Schema.decodeUnknownSync(
        Schema.fromJsonString(InProcessResult),
      )(
        line.slice(
          line.indexOf("INPROCESS-RESULT ") + "INPROCESS-RESULT ".length,
        ),
      );
      const summary = text
        .split("\n")
        .filter((candidate) => /\b(pass|fail)\b/.test(candidate))
        .slice(-3);
      lines.push(
        `@alchemy.run/test/Bun, dev: true, stage ${stage}: first frame ${result.first} ${ms(result.welcomedAfter)} after dialing ${result.edgeUrl}`,
        `bun test exited ${code}: ${summary.join(" / ")}`,
      );
      return result.first === "Welcome" && code === 0 ? "PASS" : "FAIL";
    }),
);

const main = Effect.gen(function* () {
  run = (yield* Random.nextIntBetween(0, 36 ** 5))
    .toString(36)
    .padStart(5, "0");
  const stage = `spike_relay_${run}`;
  stackOptions = {
    stage,
    edgePort: yield* freePort,
    hostPort: yield* freePort,
  };
  yield* say(
    `Relay spike, stage ${stage}, edge port ${stackOptions.edgePort}, host port ${stackOptions.hostPort}`,
  );

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      writeFileSync(markerFile, originalMarker);
      if (stackScope !== undefined) yield* Scope.close(stackScope, Exit.void);
      const removed = StageFiles.remove(stage, workers);
      const stillListening = [];
      for (const port of [stackOptions.edgePort, stackOptions.hostPort]) {
        if (yield* listening(port)) stillListening.push(port);
      }
      yield* say(
        `\nCleaned up: stopped the stack, removed ${removed.length} path(s) of stage ${stage} from .alchemy/; ports still listening: ${stillListening.length === 0 ? "none" : stillListening.join(", ")}`,
      );
    }),
  );

  app = yield* startApp;
  const started = yield* now;
  yield* startStack;
  yield* say(
    `alchemy dev ready in ${ms((yield* now) - started)} at ${edgeUrl}`,
  );
  proxy = yield* startProxy(stackOptions.edgePort);

  const only = process.argv.slice(2);
  const all: ReadonlyArray<readonly [string, typeof s1]> = [
    ["1", s1],
    ["2", s2],
    ["4", s4],
    ["5", s5],
    ["6", s6],
    ["7", s7],
    ["8", s8],
    ["9a", s9a],
    ["9b", s9b],
    ["10", s10],
    ["11", s11],
    ["12", s12],
    ["9c", s9c],
    ["13", s13],
  ];
  for (const [key, run_] of all) {
    if (only.length === 0 || only.includes(key)) yield* run_;
  }

  yield* say("\n=== Summary ===");
  for (const result of results) {
    yield* say(
      `${result.verdict.padEnd(8)} ${result.number.padEnd(4)} ${result.title}`,
    );
  }
  if (results.some((result) => result.verdict === "FAIL")) {
    return yield* Effect.fail("a scenario failed");
  }
});

BunRuntime.runMain(main.pipe(Effect.scoped));
