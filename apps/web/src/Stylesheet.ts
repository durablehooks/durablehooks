/**
 * The site's one stylesheet, served as a content-hashed asset.
 *
 * It is the stylesheet of `docs/mockups/marketing.html`, kept rule for rule
 * so the pages look exactly like the mockup, with three kinds of change:
 * the mockup's own scaffolding (its page switcher, window frame, sign-up
 * and site-map screens) is gone; its container queries on the window are
 * media queries on the viewport, and the dark tokens follow
 * `prefers-color-scheme` instead of a `data-theme` switch; and every
 * `style=` attribute the mockup used is a class here, because the pages'
 * content security policy allows no inline style.
 *
 * Brand colours are generated from `Content.ts`, so a logo added there
 * gets its colour without touching this file.
 */
import { brands } from "./Content.ts";

const base = String.raw`
      /* The dashboard's tokens, unchanged: one site, one look. */
      :root {
        --dh-bg: #ffffff;
        --dh-subtle: #fafafa;
        --dh-hover: #f5f5f5;
        --dh-border: #eaeaea;
        --dh-border-strong: #d4d4d4;
        --dh-text: #171717;
        --dh-text-2: #666666;
        --dh-text-3: #8f8f8f;
        --dh-primary: #171717;
        --dh-primary-fg: #ffffff;
        --dh-link: #0068d6;
        --dh-good: #0aac23;
        --dh-warn: #fbb315;
        --dh-bad: #dc3c3d;
        --dh-in-a: #3291ff;
        --dh-in-b: #7928ca;
        --dh-out-a: #ff7a18;
        --dh-out-b: #f0308f;
        --dh-in-s: #4f5bf5;
        --dh-out-s: #e5560b;
        --dh-json-key: #171717;
        --dh-json-str: #0a6e2c;
        --dh-json-num: #0068d6;
        --dh-shadow:
          0 1px 2px rgba(0, 0, 0, 0.04), 0 8px 24px rgba(0, 0, 0, 0.06);
        --dh-sans:
          "Geist", ui-sans-serif, system-ui, -apple-system, "Segoe UI",
          sans-serif;
        --dh-mono: "Geist Mono", ui-monospace, "SF Mono", Menlo, monospace;
        color-scheme: light dark;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --dh-bg: #0a0a0a;
          --dh-subtle: #111111;
          --dh-hover: #1a1a1a;
          --dh-border: #242424;
          --dh-border-strong: #383838;
          --dh-text: #ededed;
          --dh-text-2: #a1a1a1;
          --dh-text-3: #707070;
          --dh-primary: #ededed;
          --dh-primary-fg: #0a0a0a;
          --dh-link: #52a8ff;
          --dh-in-s: #8ea6ff;
          --dh-out-s: #ff8f4d;
          --dh-json-key: #ededed;
          --dh-json-str: #62c073;
          --dh-json-num: #52a8ff;
          --dh-shadow:
            0 1px 2px rgba(0, 0, 0, 0.4), 0 8px 24px rgba(0, 0, 0, 0.5);
        }
      }

      html {
        background: var(--dh-bg);
      }
      /*
       * The body is the mockup's .stage, and these rules keep its selectors,
       * because their weight decides what wins below: .stage a beats a
       * single-class colour, as it did in the mockup.
       */
      body.stage {
        margin: 0;
        min-height: 100vh;
        display: flex;
        flex-direction: column;
        background: var(--dh-bg);
        font-family: var(--dh-sans);
        font-size: 13px;
        line-height: 1.5;
        color: var(--dh-text);
        -webkit-font-smoothing: antialiased;
        font-feature-settings: "tnum";
      }
      .stage > main {
        flex: 1;
      }
      .stage *,
      .stage *::before,
      .stage *::after {
        box-sizing: border-box;
      }
      .stage button {
        font: inherit;
        color: inherit;
        cursor: pointer;
      }
      /*
       * In the mockup the brand and every .btn were buttons, so
       * .stage button gave them the surrounding font and colour, outranking
       * .brand and .btn. Here they are links and spans; this keeps the look
       * the mockup rendered. Two-class rules later on (.btn.lg, .btn.primary)
       * still win, as they did there.
       */
      .stage .brand,
      .stage .btn {
        font: inherit;
        color: inherit;
      }
      .stage a {
        color: inherit;
        text-decoration: none;
      }
      .stage :focus-visible {
        outline: 2px solid var(--dh-link);
        outline-offset: 2px;
      }
      .stage [hidden] {
        display: none !important;
      }
      .mono {
        font-family: var(--dh-mono);
        font-size: 12px;
      }
      .muted {
        color: var(--dh-text-2);
      }
      .faint {
        color: var(--dh-text-3);
      }
      .spacer {
        flex: 1;
      }

      /* Hidden until focused: the first stop for a keyboard. */
      .stage .skip {
        position: absolute;
        left: 12px;
        top: -48px;
        z-index: 10;
        padding: 6px 10px;
        border-radius: 6px;
        background: var(--dh-primary);
        color: var(--dh-primary-fg);
        font-weight: 500;
      }
      .stage .skip:focus {
        top: 11px;
      }

      /* ---- Shared with the dashboard ---- */
      .mark {
        width: 24px;
        height: 24px;
        border-radius: 7px;
        background: var(--dh-primary);
        color: var(--dh-primary-fg);
        display: grid;
        place-items: center;
        flex: none;
      }
      .tag {
        font-size: 11px;
        font-weight: 500;
        padding: 1px 6px;
        border-radius: 999px;
        border: 1px solid var(--dh-border);
        color: var(--dh-text-2);
        background: var(--dh-subtle);
        white-space: nowrap;
      }
      .btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 30px;
        padding: 0 11px;
        border-radius: 6px;
        border: 1px solid var(--dh-border);
        background: var(--dh-bg);
        font-weight: 500;
        white-space: nowrap;
      }
      .btn:hover {
        background: var(--dh-hover);
      }
      .btn.primary {
        background: var(--dh-primary);
        border-color: var(--dh-primary);
        color: var(--dh-primary-fg);
      }
      .btn.primary:hover {
        opacity: 0.88;
      }
      .btn.lg {
        height: 40px;
        padding: 0 16px;
        font-size: 14px;
        border-radius: 8px;
      }
      .card {
        border: 1px solid var(--dh-border);
        border-radius: 10px;
        background: var(--dh-bg);
        min-width: 0;
        overflow: hidden;
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex: none;
        background: var(--dh-text-3);
      }
      .dot.delivered {
        background: var(--dh-good);
      }
      .dot.pending {
        background: transparent;
        border: 2px solid var(--dh-warn);
      }
      .dot.none {
        background: transparent;
        border: 1.5px solid var(--dh-border-strong);
      }
      .minidots {
        display: inline-flex;
        gap: 3px;
        vertical-align: middle;
        margin-right: 8px;
      }
      .minidots .dot {
        width: 6px;
        height: 6px;
      }
      pre {
        margin: 0;
        padding: 14px 16px;
        font-family: var(--dh-mono);
        font-size: 12px;
        line-height: 1.7;
        overflow-x: auto;
      }
      pre .s {
        color: var(--dh-json-str);
      }
      pre .n {
        color: var(--dh-json-num);
      }
      pre .p,
      pre .c {
        color: var(--dh-text-3);
      }
      pre .o {
        color: var(--dh-text-2);
      }

      /* ---- Site header: the dashboard's top bar, signed out ---- */
      .site {
        display: flex;
        align-items: center;
        gap: 10px;
        height: 52px;
        padding: 0 20px;
        border-bottom: 1px solid var(--dh-border);
      }
      .brand {
        display: flex;
        align-items: center;
        gap: 10px;
        font-weight: 600;
        font-size: 14px;
        letter-spacing: -0.01em;
        border: 0;
        background: none;
        padding: 0;
      }
      .site nav {
        display: flex;
        gap: 2px;
        margin-left: 14px;
      }
      .site nav a,
      .site .signin-link {
        border: 0;
        background: none;
        padding: 5px 9px;
        border-radius: 6px;
        color: var(--dh-text-2);
      }
      .site nav a:hover,
      .site .signin-link:hover,
      .site nav a[aria-current="page"] {
        color: var(--dh-text);
      }

      /* ---- Marketing page scale ---- */
      .wrap {
        max-width: 1080px;
        margin: 0 auto;
        padding: 0 28px;
      }
      .band {
        padding: 72px 0;
        border-top: 1px solid var(--dh-border);
      }
      .band > .wrap > h2,
      .split h2 {
        font-size: 28px;
        font-weight: 600;
        letter-spacing: -0.035em;
        line-height: 1.15;
        margin: 0 0 10px;
        text-wrap: balance;
      }
      .lede {
        font-size: 15px;
        line-height: 1.6;
        color: var(--dh-text-2);
        max-width: 60ch;
        margin: 0 0 32px;
      }
      .lede code,
      .cell code,
      .plan code {
        font-family: var(--dh-mono);
        font-size: 0.88em;
        color: var(--dh-text);
      }

      /* ---- Hero ---- */
      .hero {
        position: relative;
        padding: 80px 0 48px;
        text-align: center;
        background:
          radial-gradient(
            560px 320px at 20% 0,
            color-mix(in srgb, var(--dh-in-a) 15%, transparent),
            transparent 70%
          ),
          radial-gradient(
            560px 320px at 80% 0,
            color-mix(in srgb, var(--dh-out-b) 13%, transparent),
            transparent 70%
          ),
          var(--dh-bg);
      }
      .hero::before {
        content: "";
        position: absolute;
        inset: 0;
        pointer-events: none;
        background-image: radial-gradient(
          var(--dh-border-strong) 1px,
          transparent 1px
        );
        background-size: 22px 22px;
        mask-image: radial-gradient(
          ellipse 70% 62% at 50% 34%,
          #000 25%,
          transparent 78%
        );
        opacity: 0.7;
      }
      .hero .wrap {
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: center;
      }
      .hero h1 {
        font-size: clamp(36px, 6vw, 64px);
        font-weight: 600;
        letter-spacing: -0.045em;
        line-height: 1.04;
        margin: 0 0 18px;
        max-width: 16ch;
        text-wrap: balance;
      }
      .gin,
      .gout {
        background-clip: text;
        -webkit-background-clip: text;
        color: transparent;
        padding-bottom: 0.08em;
      }
      .gin {
        background-image: linear-gradient(
          100deg,
          var(--dh-in-a),
          var(--dh-in-b)
        );
      }
      .gout {
        background-image: linear-gradient(
          100deg,
          var(--dh-out-a),
          var(--dh-out-b)
        );
      }
      .hero p {
        font-size: 17px;
        line-height: 1.55;
        color: var(--dh-text-2);
        max-width: 50ch;
        margin: 0 0 26px;
        text-wrap: balance;
      }
      .cta {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        align-items: center;
      }
      .hero .btn.primary {
        box-shadow:
          0 6px 20px -6px color-mix(in srgb, var(--dh-in-b) 55%, transparent),
          0 6px 20px -8px color-mix(in srgb, var(--dh-out-b) 55%, transparent);
      }
      .fine {
        margin-top: 14px;
        font-size: 12px;
        color: var(--dh-text-3);
      }

      /* Sources, the gateway, destinations. Blue is inbound, orange outbound. */
      .dia {
        display: block;
        width: 100%;
        max-width: 860px;
        height: auto;
        margin-top: 44px;
        font-family: var(--dh-sans);
      }
      .dia .chip {
        fill: var(--dh-bg);
        stroke: var(--dh-border-strong);
      }
      .dia .hub {
        fill: var(--dh-primary);
      }
      .dia .hubicon {
        color: var(--dh-primary-fg);
      }
      .dia text {
        fill: var(--dh-text);
        font-size: 13px;
        font-weight: 500;
      }
      .dia text.cap {
        font-family: var(--dh-mono);
        font-size: 10.5px;
        font-weight: 400;
        fill: var(--dh-text-3);
      }
      .dia .in {
        color: var(--dh-in-s);
      }
      .dia .out {
        color: var(--dh-out-s);
      }
      .dia .wire {
        fill: none;
        stroke: color-mix(in srgb, currentColor 34%, var(--dh-border));
        stroke-width: 1.3;
      }
      .dia .flow {
        fill: none;
        stroke: currentColor;
        stroke-width: 2.4;
        stroke-linecap: round;
        stroke-dasharray: 18 460;
        stroke-dashoffset: 478;
        animation: flow 3.6s linear infinite;
      }
      @keyframes flow {
        to {
          stroke-dashoffset: 0;
        }
      }

      /* ---- Providers ---- */
      .logos {
        border-top: 1px solid var(--dh-border);
        padding: 22px 0 24px;
        text-align: center;
      }
      .logos small {
        display: block;
        font-family: var(--dh-mono);
        font-size: 11px;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--dh-text-3);
        margin-bottom: 14px;
      }
      .logorow {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 12px 26px;
      }
      .lg {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 14px;
        font-weight: 500;
        letter-spacing: -0.01em;
        color: var(--dh-text-2);
        white-space: nowrap;
      }
      .lg svg {
        flex: none;
      }

      /* ---- Colour for the two directions ---- */
      .ic {
        width: 32px;
        height: 32px;
        border-radius: 9px;
        display: grid;
        place-items: center;
        margin-bottom: 12px;
        color: #ffffff;
        flex: none;
      }
      .ic.in {
        background: linear-gradient(135deg, var(--dh-in-a), var(--dh-in-b));
        box-shadow: 0 4px 12px -4px
          color-mix(in srgb, var(--dh-in-b) 60%, transparent);
      }
      .ic.out {
        background: linear-gradient(135deg, var(--dh-out-a), var(--dh-out-b));
        box-shadow: 0 4px 12px -4px
          color-mix(in srgb, var(--dh-out-b) 60%, transparent);
      }
      .ic.both {
        background: linear-gradient(
          135deg,
          var(--dh-in-a),
          var(--dh-in-b) 45%,
          var(--dh-out-b) 75%,
          var(--dh-out-a)
        );
        box-shadow: 0 4px 12px -4px
          color-mix(in srgb, var(--dh-out-b) 50%, transparent);
      }
      .ic.tool {
        background: var(--dh-primary);
        color: var(--dh-primary-fg);
      }
      .kicker {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .kicker.in {
        color: var(--dh-in-s);
      }
      .kicker.out {
        color: var(--dh-out-s);
      }
      .kicker.both {
        background-image: linear-gradient(
          90deg,
          var(--dh-in-s),
          var(--dh-out-s)
        );
        background-clip: text;
        -webkit-background-clip: text;
        color: transparent;
        width: fit-content;
      }
      .kicker.both svg {
        color: var(--dh-in-s);
      }

      /* ---- Where sent webhooks can go ---- */
      .chan {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 10px 14px;
        margin-top: 16px;
        padding: 14px 16px;
        border: 1px solid var(--dh-border);
        border-radius: 10px;
      }
      .chan > b {
        font-weight: 600;
        margin-right: 4px;
        white-space: nowrap;
      }
      .pill {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        height: 30px;
        padding: 0 11px 0 9px;
        border: 1px solid var(--dh-border);
        border-radius: 999px;
        background: var(--dh-bg);
        font-weight: 500;
        white-space: nowrap;
      }
      .mini {
        display: inline-flex;
        gap: 9px;
        align-items: center;
      }
      .line .mini svg,
      .pill svg,
      .lg svg,
      .duo h3 svg {
        color: inherit;
      }
      .duo h3 {
        display: flex;
        align-items: center;
        gap: 9px;
      }

      /* ---- Closing banner ---- */
      .band.close {
        background: var(--dh-bg);
      }
      .banner {
        flex: 1;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 20px 32px;
        padding: 36px 40px;
        border-radius: 16px;
        background:
          radial-gradient(120% 170% at 0 0, #3291ff, transparent 55%),
          radial-gradient(120% 170% at 100% 100%, #ff7a18, transparent 55%),
          linear-gradient(120deg, #7928ca, #f0308f);
      }
      .close .banner h2 {
        color: #ffffff;
      }
      .close .banner p {
        color: rgba(255, 255, 255, 0.88);
      }
      .banner .btn.primary {
        background: #ffffff;
        border-color: #ffffff;
        color: #171717;
      }
      .banner .btn:not(.primary) {
        background: rgba(255, 255, 255, 0.14);
        border-color: rgba(255, 255, 255, 0.45);
        color: #ffffff;
      }

      /* ---- Features: a title, one line, and a piece of the product ---- */
      .band > .wrap > .lede.tight {
        margin-bottom: 28px;
      }
      .kicker {
        font-family: var(--dh-mono);
        font-size: 11px;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--dh-text-3);
        margin-bottom: 10px;
      }
      .grid6 {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 1px;
        background: var(--dh-border);
        border: 1px solid var(--dh-border);
        border-radius: 10px;
        overflow: hidden;
      }
      .ft {
        background: var(--dh-bg);
        padding: 20px 20px 0;
        display: flex;
        flex-direction: column;
        min-width: 0;
      }
      .ft h3 {
        font-size: 15px;
        font-weight: 600;
        letter-spacing: -0.015em;
        margin: 0 0 3px;
      }
      .ft p {
        margin: 0 0 18px;
        color: var(--dh-text-2);
        font-size: 13.5px;
        line-height: 1.5;
      }
      .ui {
        margin-top: auto;
        height: 124px;
        border: 1px solid var(--dh-border);
        border-bottom: 0;
        border-radius: 8px 8px 0 0;
        background: var(--dh-subtle);
        overflow: hidden;
        font-size: 12px;
      }
      .line {
        display: flex;
        align-items: center;
        gap: 8px;
        height: 34px;
        padding: 0 12px;
        border-bottom: 1px solid var(--dh-border);
        white-space: nowrap;
        min-width: 0;
      }
      .line b {
        font-weight: 500;
      }
      .line .clip {
        overflow: hidden;
        text-overflow: ellipsis;
        color: var(--dh-text-2);
      }
      .line svg {
        color: var(--dh-border-strong);
        flex: none;
      }
      .line.off {
        color: var(--dh-text-3);
      }
      .line.off .clip {
        color: var(--dh-text-3);
        text-decoration: line-through;
      }
      .line.new {
        animation: arrive 0.5s ease-out;
      }
      @keyframes arrive {
        from {
          background: var(--dh-hover);
        }
        to {
          background: transparent;
        }
      }
      .btn.sm {
        height: 24px;
        padding: 0 8px;
        font-size: 12px;
      }
      .dot.failed {
        background: var(--dh-bad);
      }
      .minidots {
        margin-right: 0;
      }

      /* ---- Customer portal ---- */
      .portal {
        display: grid;
        grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
        border: 1px solid var(--dh-border);
        border-radius: 10px;
        overflow: hidden;
        margin-top: 16px;
      }
      .psay {
        padding: 24px;
        align-self: center;
      }
      .psay h3 {
        font-size: 18px;
        font-weight: 600;
        letter-spacing: -0.025em;
        margin: 0 0 4px;
      }
      .psay p {
        margin: 0 0 16px;
        color: var(--dh-text-2);
        font-size: 14px;
        line-height: 1.55;
      }
      .pshot {
        background: var(--dh-subtle);
        border-left: 1px solid var(--dh-border);
        padding: 24px 24px 0;
        min-width: 0;
      }
      .pframe {
        background: var(--dh-bg);
        border: 1px solid var(--dh-border);
        border-bottom: 0;
        border-radius: 8px 8px 0 0;
        box-shadow: var(--dh-shadow);
        font-size: 12px;
        overflow: hidden;
      }
      .host {
        display: flex;
        gap: 6px;
        align-items: center;
        height: 34px;
        padding: 0 12px;
        border-bottom: 1px solid var(--dh-border);
        background: var(--dh-subtle);
        color: var(--dh-text-3);
        white-space: nowrap;
      }
      .host b {
        font-weight: 500;
        color: var(--dh-text);
      }
      .phead {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 10px 12px 8px;
        border-bottom: 1px solid var(--dh-border);
      }
      .phead b {
        font-weight: 600;
      }
      .pframe .line:last-child {
        border-bottom: 0;
      }
      .lab {
        width: 58px;
        flex: none;
        color: var(--dh-text-2);
      }
      .bar {
        display: block;
        height: 6px;
        border-radius: 3px;
        background: var(--dh-text-3);
        flex: none;
      }

      /* ---- Tools ---- */
      .tools {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 16px;
      }
      .tool {
        display: flex;
        flex-direction: column;
      }
      .tool .say {
        padding: 18px 18px 16px;
      }
      .tool h3 {
        font-size: 15px;
        font-weight: 600;
        letter-spacing: -0.015em;
        margin: 0 0 3px;
      }
      .tool p {
        margin: 0 0 10px;
        color: var(--dh-text-2);
        font-size: 13.5px;
        line-height: 1.5;
      }
      .more {
        font-weight: 500;
        font-size: 13px;
      }
      .more::after {
        content: " \2192";
        color: var(--dh-text-3);
      }
      .tool pre {
        flex: 1;
        border-top: 1px solid var(--dh-border);
        background: var(--dh-subtle);
        font-size: 11.5px;
      }

      /* ---- Ready for production ---- */
      .duo {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 16px;
      }
      .duo .card {
        padding: 22px;
      }
      .duo h3 {
        font-size: 18px;
        font-weight: 600;
        letter-spacing: -0.025em;
        margin: 0 0 4px;
      }
      .duo p {
        margin: 0 0 16px;
        color: var(--dh-text-2);
        font-size: 14px;
        line-height: 1.55;
        max-width: 46ch;
      }
      .ticks {
        list-style: none;
        margin: 0;
        padding: 14px 0 0;
        border-top: 1px solid var(--dh-border);
        display: grid;
        gap: 8px;
        font-size: 13.5px;
      }
      .ticks li {
        display: flex;
        align-items: baseline;
        gap: 9px;
      }
      .ticks .dot {
        position: relative;
        top: -1px;
      }

      /* ---- Closing band and footer ---- */
      .close {
        background: var(--dh-subtle);
      }
      .close .wrap {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 20px 32px;
      }
      .close h2 {
        font-size: 28px;
        font-weight: 600;
        letter-spacing: -0.035em;
        line-height: 1.15;
        margin: 0 0 6px;
      }
      .close p {
        margin: 0;
        color: var(--dh-text-2);
        font-size: 15px;
      }
      .sitefoot {
        border-top: 1px solid var(--dh-border);
        padding: 22px 0;
        color: var(--dh-text-2);
        font-size: 12px;
      }
      .sitefoot .wrap {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px 18px;
      }
      .sitefoot a:hover {
        color: var(--dh-text);
      }

      /* ---- Pricing ---- */
      .pagehead {
        padding: 64px 0 36px;
      }
      .pagehead h1 {
        font-size: clamp(30px, 4.2vw, 44px);
        font-weight: 600;
        letter-spacing: -0.04em;
        line-height: 1.05;
        margin: 0 0 12px;
      }
      .pagehead .lede {
        margin: 0;
      }
      .plans {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 16px;
        padding-bottom: 72px;
      }
      .plan {
        padding: 22px;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .plan.featured {
        border-color: var(--dh-text);
      }
      .plan h2 {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 15px;
        font-weight: 600;
        margin: 0;
      }
      .plan .price {
        font-size: 30px;
        font-weight: 600;
        letter-spacing: -0.04em;
        line-height: 1.1;
      }
      .plan .price span {
        font-size: 14px;
        font-weight: 400;
        letter-spacing: 0;
        color: var(--dh-text-2);
      }
      .plan .price small {
        display: block;
        font-size: 13px;
        font-weight: 400;
        letter-spacing: 0;
        color: var(--dh-text-2);
        margin-top: 6px;
        line-height: 1.5;
      }
      .plan ul {
        list-style: none;
        margin: 0;
        padding: 14px 0 0;
        border-top: 1px solid var(--dh-border);
        display: grid;
        gap: 9px;
        font-size: 13.5px;
        flex: 1;
      }
      .plan li {
        display: flex;
        align-items: baseline;
        gap: 9px;
      }
      .plan li .dot {
        position: relative;
        top: -1px;
      }
      .plan .btn {
        justify-content: center;
      }

      /* ---- Narrow screens ---- */
      @media (max-width: 900px) {
        .hero {
          padding: 56px 0 44px;
        }
        .band {
          padding: 52px 0;
        }
        .grid6 {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
        .tools,
        .duo,
        .plans,
        .portal {
          grid-template-columns: minmax(0, 1fr);
        }
        .pshot {
          border-left: 0;
          border-top: 1px solid var(--dh-border);
        }
        .site nav .opt {
          display: none;
        }
      }
      @media (max-width: 560px) {
        .wrap {
          padding: 0 16px;
        }
        .site {
          padding: 0 14px;
        }
        .site nav,
        .site .signin-link,
        .dia {
          display: none;
        }
        .grid6 {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .line.new {
          animation: none;
        }
        .dia .flow {
          display: none;
        }
      }
`;

/**
 * What the mockup wrote as `style=` attributes: the diagram's staggered
 * pulses, the trace bars, and the footer's small mark.
 */
const fromAttributes = String.raw`
      .dia .flow.d1 { animation-delay: 0s; }
      .dia .flow.d2 { animation-delay: 0.9s; }
      .dia .flow.d3 { animation-delay: 1.8s; }
      .dia .flow.d4 { animation-delay: 2.7s; }
      .dia .flow.d5 { animation-delay: 1.3s; }
      .dia .flow.d6 { animation-delay: 2.2s; }
      .dia .flow.d7 { animation-delay: 3.1s; }
      .dia .flow.d8 { animation-delay: 4s; }
      .bar.t1 { width: 6%; }
      .bar.t2 { width: 12%; margin-left: 6%; }
      .bar.t3 { width: 32%; margin-left: 14%; }
      .mark.small { width: 20px; height: 20px; border-radius: 6px; }
      /* A colour on an icon was an inline style, which beat every rule. */
      .c-out { color: var(--dh-out-s) !important; }
      .c-inherit { color: inherit !important; }

      /* The 404 page, which the mockup does not have. */
      .pagehead.notfound { padding-bottom: 120px; }
      .notfound .cta { margin-top: 24px; }
`;

/** One class per brand colour: `.c-stripe { color: #635BFF }`. */
const brandColours = Object.entries(brands)
  .flatMap(([key, brand]) =>
    brand.colour === undefined
      ? []
      : [`.c-${key} { color: ${brand.colour} !important; }`],
  )
  .join("\n");

/** The whole stylesheet. */
export const css = `${base}${fromAttributes}${brandColours}\n`;
