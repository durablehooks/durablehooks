/**
 * The types of `plugin.js`, which the linter loads as plain JavaScript,
 * for its test. Only what the test reaches is described.
 */
interface Rule {
  readonly meta: {
    readonly messages: Readonly<Record<string, string>>;
  };
  readonly create: (context: {
    readonly report: (report: {
      readonly node: unknown;
      readonly messageId: string;
    }) => void;
  }) => Readonly<Record<string, (node: never) => void>>;
}

declare const plugin: {
  readonly meta: { readonly name: string };
  readonly rules: {
    readonly "classes-through-cn": Rule;
    readonly "no-style-attribute": Rule;
  };
};

export default plugin;
