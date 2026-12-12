/**
 * The registry: every preset, the one list everything else reads.
 *
 * From it come the presets' names, the Schema a source's `verify` is
 * checked with, and `resolve`, which turns what a source says into the
 * scheme to run. The object, `dh verify`, `dh trigger`, the config file's
 * types and the dashboard all read this module and none names a provider,
 * so adding one is a file in `presets/` and its line here.
 *
 * A source's `verify`, as a config file writes it, is one of:
 *
 * - a preset's name: `"stripe"`;
 * - a preset, with how it is run: `{ as: "stripe", mode: "report",
 *   toleranceSeconds: 600 }`;
 * - a pattern written out, which is all a custom source is:
 *   `{ as: "hmac", algorithm: "sha256", ..., mode: "report" }`.
 *
 * Pure and free of any runtime, so a browser can run it as the object
 * does.
 */
import { Option, Schema } from "effect";
import * as Basic from "./patterns/Basic.ts";
import * as Hmac from "./patterns/Hmac.ts";
import * as Token from "./patterns/Token.ts";
import type { Preset } from "./Preset.ts";
import { github } from "./presets/GitHub.ts";
import { polar } from "./presets/Polar.ts";
import { gitlab } from "./presets/GitLab.ts";
import { shopify } from "./presets/Shopify.ts";
import { standardWebhooks } from "./presets/StandardWebhooks.ts";
import { stripe } from "./presets/Stripe.ts";
import { svix } from "./presets/Svix.ts";
import * as Scheme from "./Scheme.ts";

/** Every preset, by its name. */
export const presets = {
  stripe,
  github,
  shopify,
  "standard-webhooks": standardWebhooks,
  svix,
  gitlab,
  polar,
} as const satisfies Record<string, Preset>;

export type PresetName = keyof typeof presets;

/** The presets' names, in the registry's order. */
export const presetNames = Object.keys(presets) as ReadonlyArray<PresetName>;

export const PresetName = Schema.Literals(presetNames);

/** The preset of a name. */
export const presetOf = (name: PresetName): Preset => presets[name];

/** Whether a preset signs a timestamp, so has a tolerance to change. */
const hasTolerance = (preset: Preset): boolean =>
  preset.pattern === "hmac" && preset.settings.timestamp !== undefined;

/**
 * A preset, with how it is run: one form per preset, each with its name as
 * a literal, so the union below tells every form by its `as` alone. A
 * pattern written out is then never also read, and refused, as a preset.
 */
const presetForm = (name: PresetName) =>
  Schema.Struct({
    as: Schema.Literal(name),
    /** Absent: `enforce`. */
    mode: Schema.optionalKey(Scheme.Mode),
    /** Absent: the preset's own. Only for a preset that signs a timestamp. */
    toleranceSeconds: Schema.optionalKey(Hmac.ToleranceSeconds),
  }).check(
    Schema.makeFilter((form) =>
      form.toleranceSeconds === undefined || hasTolerance(presets[name])
        ? true
        : {
            path: ["toleranceSeconds"],
            issue: `${name} signs no timestamp, so it has no tolerance to set`,
          },
    ),
  );

export const presetForms = presetNames.map(presetForm);
export type PresetForm = (typeof presetForms)[number]["Type"];

/** An HMAC written out. */
export const HmacForm = Schema.Struct({
  as: Schema.Literal("hmac"),
  ...Hmac.fields,
  mode: Schema.optionalKey(Scheme.Mode),
}).check(Hmac.consistent);
export type HmacForm = typeof HmacForm.Type;

/** A shared token written out. */
export const TokenForm = Schema.Struct({
  as: Schema.Literal("token"),
  ...Token.fields,
  mode: Schema.optionalKey(Scheme.Mode),
});
export type TokenForm = typeof TokenForm.Type;

/** Basic authentication, which has nothing to write out but its mode. */
export const BasicForm = Schema.Struct({
  as: Schema.Literal("basic"),
  ...Basic.fields,
  mode: Schema.optionalKey(Scheme.Mode),
});
export type BasicForm = typeof BasicForm.Type;

const presetList = presetNames.map((name) => `"${name}"`).join(", ");

/** What a source's `verify` may be. */
export const Verify = Schema.Union([
  PresetName,
  ...presetForms,
  HmacForm,
  TokenForm,
  BasicForm,
]).annotate({
  expected: `a preset's name (${presetList}), { as: <a preset's name>, ... }, or a pattern written out, { as: "hmac" | "token" | "basic", ... }`,
});
export type Verify = typeof Verify.Type;

/** A preset with its tolerance changed, where it has one. */
const withTolerance = (
  preset: Preset,
  toleranceSeconds: number | undefined,
): Preset => {
  if (
    toleranceSeconds === undefined ||
    preset.pattern !== "hmac" ||
    preset.settings.timestamp === undefined
  ) {
    return preset;
  }
  return {
    ...preset,
    settings: {
      ...preset.settings,
      timestamp: { ...preset.settings.timestamp, toleranceSeconds },
    },
  };
};

const fromPreset = (
  preset: Preset,
  mode: Scheme.Mode | undefined,
): Scheme.Scheme =>
  Scheme.make({
    pattern: preset.pattern,
    settings: preset.settings,
    mode: mode ?? Scheme.defaultMode,
    preset: Option.some(preset),
  });

/** What a decoded `verify` runs as. */
export const resolve = (verify: Verify): Scheme.Scheme => {
  if (typeof verify === "string") {
    return fromPreset(presets[verify], undefined);
  }
  switch (verify.as) {
    case "hmac": {
      const { as: _, mode, ...settings } = verify;
      return Scheme.make({
        pattern: "hmac",
        settings,
        mode: mode ?? Scheme.defaultMode,
        preset: Option.none(),
      });
    }
    case "token": {
      const { as: _, mode, ...settings } = verify;
      return Scheme.make({
        pattern: "token",
        settings,
        mode: mode ?? Scheme.defaultMode,
        preset: Option.none(),
      });
    }
    case "basic": {
      const { as: _, mode, ...settings } = verify;
      return Scheme.make({
        pattern: "basic",
        settings,
        mode: mode ?? Scheme.defaultMode,
        preset: Option.none(),
      });
    }
    default:
      return fromPreset(
        withTolerance(presets[verify.as], verify.toleranceSeconds),
        verify.mode,
      );
  }
};
