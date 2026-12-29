/**
 * The types of `plugin.js`, which the linter loads as plain JavaScript,
 * for its test. Only what the test reaches is described.
 */
interface Rule {
  readonly create: (context: {
    readonly report: (report: {
      readonly node: unknown;
      readonly messageId: string;
    }) => void;
  }) => Readonly<Record<string, (node: never) => void>>;
}

declare const plugin: {
  readonly meta: { readonly name: string };
  readonly rules: { readonly "no-shared-work": Rule };
};

export default plugin;
