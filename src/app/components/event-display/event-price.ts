import type { EventTicketOptionSchema } from "../../../db/schemas/EventSchema";

type PricedTicket = Pick<EventTicketOptionSchema, "price" | "availability">;

export function freePriceLabel(): string {
  return $localize`:@@event_price.free:Free`;
}

export function formatEventPrice(
  amount: number,
  currency: string,
  locale: string,
): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    }).format(amount);
  } catch {
    // Organizers type the currency by hand, and Intl rejects anything that does
    // not look like a code.
    return `${amount} ${currency}`;
  }
}

/**
 * What an event costs, in a few words: "Free", "CHF 30", "From CHF 30" or
 * "Sold out". Null when nobody entered a price, which must not read as free.
 */
export function eventPriceLabel(
  event: { isFree?: boolean; ticketOptions: readonly PricedTicket[] },
  locale: string,
): string | null {
  if (event.isFree) return freePriceLabel();

  const offered = event.ticketOptions.filter(
    (ticket) => ticket.availability !== "ended",
  );
  const open = offered.filter((ticket) => ticket.availability !== "sold_out");
  if (offered.length > 0 && open.length === 0) {
    return $localize`:@@event_tickets.availability.sold_out:Sold out`;
  }

  // Amounts compare only within one currency.
  const currency = open.find((ticket) => ticket.price)?.price?.currency;
  if (!currency) return null;
  const prices = open.flatMap(({ price }) =>
    price?.currency === currency ? [price] : [],
  );
  const amounts = prices
    .flatMap((price) =>
      "amount" in price ? [price.amount] : [price.min_amount, price.max_amount],
    )
    .sort((a, b) => a - b);
  const allPricesKnown = prices.length === open.length;
  const lowest = amounts[0];
  const highest = amounts[amounts.length - 1];

  if (highest === 0) return allPricesKnown ? freePriceLabel() : null;
  if (lowest === 0) {
    const lowestPaid = formatEventPrice(
      amounts.find((amount) => amount > 0)!,
      currency,
      locale,
    );
    return $localize`:@@event_price.free_or_from:Free or from ${lowestPaid}:PRICE:`;
  }
  const price = formatEventPrice(lowest, currency, locale);
  return lowest === highest && allPricesKnown
    ? price
    : $localize`:@@event_price.from:From ${price}:PRICE:`;
}
