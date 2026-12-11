/**
 * The types of `plugin.js`, which the linter loads as plain JavaScript,
 * for its test. Only what the test reaches is described.
 */
interface Rule {
  readonly meta: {
    readonly messages: Readonly<Record<string, string>>;
  };
  readonly create: (context: {
    readonly filename: string;
    readonly options: ReadonlyArray<unknown>;
    readonly sourceCode: { readonly getText: (node: never) => string };
    readonly report: (report: {
      readonly node: unknown;
      readonly messageId: string;
      readonly data?: Readonly<Record<string, string>>;
    }) => void;
  }) => Readonly<Record<string, (node: never) => void>>;
}

declare const plugin: {
  readonly meta: { readonly name: string };
  readonly rules: {
    readonly "no-waiting": Rule;
    readonly "no-env-writes": Rule;
  };
};

export default plugin;
