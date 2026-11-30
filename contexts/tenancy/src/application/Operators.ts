/**
 * Who is an operator: whoever holds an account with an address on the list
 * the deployment keeps (addresses separated by commas, read through
 * `OperatorList`). Nothing the service stores can make anyone one, so there
 * is no way to become an operator through the database or a screen.
 *
 * Addresses are compared without regard to case or surrounding space. An
 * empty list means nobody is an operator. The list is asked on every
 * question, so an address taken off it stops working as soon as the list's
 * adapter reads the change. A list that cannot be read fails the question:
 * nobody is let in on a guess.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, Effect, Layer, Option } from "effect";
import { normalizeAddress, Operator } from "../domain/Operator.ts";
import type { UserId } from "../domain/UserId.ts";
import { OperatorList } from "./OperatorList.ts";

/** The addresses in a list separated by commas, as they are compared. */
export const parseAddresses = (text: string): ReadonlySet<string> =>
  new Set(
    text
      .split(",")
      .map(normalizeAddress)
      .filter((address) => address !== ""),
  );

export class Operators extends Context.Service<
  Operators,
  {
    /**
     * The addresses on the list, as they are compared, each once, in the
     * order the list gives them. For a use case that shows them to an
     * operator (`People.operators`), never to anyone else.
     */
    readonly addresses: Effect.Effect<ReadonlyArray<string>, PersistenceError>;

    /** Whether an address is on the list. */
    readonly isOperator: (
      email: string,
    ) => Effect.Effect<boolean, PersistenceError>;

    /** The operator a person is, if their address is on the list. */
    readonly recognise: (person: {
      readonly userId: UserId;
      readonly email: string;
    }) => Effect.Effect<Option.Option<Operator>, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/Operators") {
  static readonly layer = Layer.effect(
    Operators,
    Effect.gen(function* () {
      const list = yield* OperatorList;

      const addresses = Effect.map(list.read, (text) => [
        ...parseAddresses(text),
      ]).pipe(Effect.withSpan("Operators.addresses"));

      const isOperator = Effect.fn("Operators.isOperator")(function* (
        email: string,
      ) {
        return parseAddresses(yield* list.read).has(normalizeAddress(email));
      });

      const recognise = Effect.fn("Operators.recognise")(function* (person: {
        readonly userId: UserId;
        readonly email: string;
      }) {
        return (yield* isOperator(person.email))
          ? Option.some(new Operator(person))
          : Option.none();
      });

      return Operators.of({ addresses, isOperator, recognise });
    }),
  );
}
