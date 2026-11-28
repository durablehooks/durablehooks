/**
 * The design rules `@shadcn/lint` cannot see for itself.
 *
 * That linter reads the classes written in a helper call such as
 * `cn("flex gap-2")`, and checks them against the tokens of
 * `src/styles/tailwind.css`. It does not know Effect UI's builders, where a
 * class is the argument of a method: `h.div.class("flex gap-2")`. So the
 * first rule here sends every class through `cn`, where the other linter
 * finds it, and also a class handed to a component as its `class` option,
 * `Card(h, { class: "mt-2" })`, which the other linter reads no better.
 * The second keeps styling out of `style` attributes, which no linter
 * reads at all.
 *
 * It runs in `bun lint`, loaded from `bunfig.toml`.
 */

/** Whether an expression is class text written in place. */
const isClassText = (node) => {
  switch (node.type) {
    case "Literal":
      return typeof node.value === "string";
    case "TemplateLiteral":
      return true;
    case "BinaryExpression":
      return node.operator === "+";
    case "LogicalExpression":
      return isClassText(node.right);
    case "ConditionalExpression":
      return isClassText(node.consequent) || isClassText(node.alternate);
    default:
      return false;
  }
};

const isMethod = (node, name) =>
  node.callee.type === "MemberExpression" &&
  !node.callee.computed &&
  node.callee.property.type === "Identifier" &&
  node.callee.property.name === name;

const classesThroughCn = {
  meta: {
    type: "problem",
    messages: {
      direct:
        'Write classes through cn: `.class(cn("..."))`. The design linter only reads classes inside cn(...), so a class written straight into .class(...) is never checked against the theme.',
      attribute:
        'Set classes with `.class(cn("..."))`, not as a `class` attribute, so the design linter reads them.',
      option:
        'Write a `class` option through cn: `{ class: cn("...") }`. The design linter only reads classes inside cn(...), so a class handed to a component as text is never checked against the theme.',
    },
    schema: [],
  },
  create(context) {
    return {
      Property(node) {
        if (
          !node.computed &&
          (node.key.type === "Identifier"
            ? node.key.name === "class"
            : node.key.value === "class") &&
          isClassText(node.value)
        ) {
          context.report({ node: node.value, messageId: "option" });
        }
      },
      CallExpression(node) {
        if (isMethod(node, "class")) {
          for (const argument of node.arguments) {
            if (isClassText(argument)) {
              context.report({ node: argument, messageId: "direct" });
            }
          }
          return;
        }
        const [first] = node.arguments;
        if (
          isMethod(node, "attr") &&
          first?.type === "Literal" &&
          first.value === "class"
        ) {
          context.report({ node: first, messageId: "attribute" });
        }
      },
    };
  },
};

const noStyleAttribute = {
  meta: {
    type: "problem",
    messages: {
      style:
        "Style with classes from the theme, not a `style` attribute. For a size that is computed, such as a bar's height, use `.style({ ... })` with that one property.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const [first] = node.arguments;
        if (
          isMethod(node, "attr") &&
          first?.type === "Literal" &&
          first.value === "style"
        ) {
          context.report({ node: first, messageId: "style" });
          return;
        }
        if (isMethod(node, "attrs") && first?.type === "ObjectExpression") {
          for (const property of first.properties) {
            if (
              property.type === "Property" &&
              !property.computed &&
              (property.key.name === "style" || property.key.value === "style")
            ) {
              context.report({ node: property.key, messageId: "style" });
            }
          }
        }
      },
    };
  },
};

export default {
  meta: { name: "web" },
  rules: {
    "classes-through-cn": classesThroughCn,
    "no-style-attribute": noStyleAttribute,
  },
};
