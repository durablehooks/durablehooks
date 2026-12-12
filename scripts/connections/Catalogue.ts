/**
 * Distilled publishes these event names as erased types. Read the pinned
 * SDK's syntax tree only during refresh and tests. Fail on an unfamiliar
 * declaration so a generator change cannot silently empty an event picker.
 */
import { parseSync } from "oxc-parser";

const discover = async (module: string, name: string) => {
  const path = Bun.resolveSync(module, import.meta.dir);
  const parsed = parseSync(path, await Bun.file(path).text());
  if (parsed.errors.length === 0) {
    for (const statement of parsed.program.body) {
      if (statement.type !== "ExportNamedDeclaration") continue;
      const d = statement.declaration;
      if (
        d?.type === "TSInterfaceDeclaration" &&
        d.id.name === name &&
        !d.extends.length &&
        d.body.body.length > 0
      ) {
        return d.body.body
          .map((member) => {
            if (
              member.type === "TSPropertySignature" &&
              member.key.type === "Identifier" &&
              !member.computed
            )
              return member.key.name;
            if (
              member.type === "TSPropertySignature" &&
              member.key.type === "Literal" &&
              typeof member.key.value === "string" &&
              !member.computed
            )
              return member.key.value;
            throw new Error(`Unsupported member of ${name}`);
          })
          .sort();
      }
      if (
        d?.type === "TSTypeAliasDeclaration" &&
        d.id.name === name &&
        d.typeAnnotation.type === "TSUnionType"
      ) {
        return d.typeAnnotation.types
          .map((item) => {
            if (
              item.type === "TSLiteralType" &&
              item.literal.type === "Literal" &&
              typeof item.literal.value === "string"
            )
              return item.literal.value;
            throw new Error(`Unsupported member of ${name}`);
          })
          .sort();
      }
    }
  }
  throw new Error(`Cannot extract ${name} from ${module}`);
};

export const catalogue = async () => ({
  polar: {
    events: await discover("@distilled.cloud/polar/polar", "WebhookEventType"),
    versions: await discover(
      "@distilled.cloud/polar/polar",
      "WebhooksCreateWebhookEndpointRequestApiVersion",
    ),
  },
  github: {
    events: await discover("@distilled.cloud/github/webhooks", "WebhookEvents"),
  },
});

if (import.meta.main) {
  const data = await catalogue();
  await Bun.write(
    new URL("../../packages/api/src/catalogue.json", import.meta.url),
    JSON.stringify(data, null, 2) + "\n",
  );
}
