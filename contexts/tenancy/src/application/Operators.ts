/**
 * Who is an operator: whoever holds an account with an address on the list
 * the deployment was given (`DURABLEHOOKS_OPERATORS`, addresses separated by
 * commas). Nothing stored can make anyone one, so there is no way to become
 * an operator through the database or a screen.
 *
 * Addresses are compared without regard to case or surrounding space. An
 * empty list, as when the variable is unset, means nobody is an operator.
 * The list is asked on every request, so an address removed from it stops
 * working with the next request after the redeploy.
 */
import { Context, Layer, Option } from "effect";
import { normalizeAddress, Operator } from "../domain/Operator.ts";
import type { UserId } from "../domain/UserId.ts";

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
    /** Whether an address is on the list. */
    readonly isOperator: (email: string) => boolean;

    /** The operator a person is, if their address is on the list. */
    readonly recognise: (person: {
      readonly userId: UserId;
      readonly email: string;
    }) => Option.Option<Operator>;
  }
>()("@durablehooks/tenancy/application/Operators") {
  /** Operators from a list of addresses separated by commas. */
  static readonly fromList = (text: string): Operators["Service"] => {
    const addresses = parseAddresses(text);
    const isOperator = (email: string) =>
      addresses.has(normalizeAddress(email));
    return Operators.of({
      isOperator,
      recognise: (person) =>
        isOperator(person.email)
          ? Option.some(new Operator(person))
          : Option.none(),
    });
  };

  static readonly layer = (text: string) =>
    Layer.succeed(Operators, Operators.fromList(text));
}
