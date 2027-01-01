import { describe, expect, it } from "vitest";
import type { EventTicketOptionSchema } from "../../../db/schemas/EventSchema";
import { eventPriceLabel, formatEventPrice } from "./event-price";

type Ticket = Pick<EventTicketOptionSchema, "price" | "availability">;

const chf = (amount: number, availability?: Ticket["availability"]): Ticket => ({
  price: { currency: "CHF", amount },
  ...(availability ? { availability } : {}),
});
const label = (ticketOptions: Ticket[], isFree = false) =>
  // Intl separates code and amount with a no-break space.
  eventPriceLabel({ isFree, ticketOptions }, "en")?.replace(/\u00a0/gu, " ") ??
  null;

describe("eventPriceLabel", () => {
  it("says nothing while the price is unknown, so it cannot read as free", () => {
    expect(label([])).toBeNull();
    expect(label([{ availability: "available" }])).toBeNull();
  });

  it("names events marked as free, whatever their tickets say", () => {
    expect(label([], true)).toBe("Free");
    expect(label([chf(30)], true)).toBe("Free");
  });

  it("names the one price, and the lowest of several", () => {
    expect(label([chf(30)])).toBe("CHF 30");
    expect(label([chf(30), chf(30)])).toBe("CHF 30");
    expect(label([chf(45), chf(30)])).toBe("From CHF 30");
    expect(label([{ price: { currency: "CHF", min_amount: 20, max_amount: 50 } }])).toBe(
      "From CHF 20",
    );
  });

  it("does not claim an exact price while another ticket has none", () => {
    expect(label([chf(30), {}])).toBe("From CHF 30");
    expect(label([chf(0), {}])).toBeNull();
  });

  it("tells free tickets from a mix of free and paid ones", () => {
    expect(label([chf(0)])).toBe("Free");
    expect(label([chf(0), chf(15), chf(40)])).toBe("Free or from CHF 15");
  });

  it("counts a range from 0 as free, without naming its upper end", () => {
    const range = { price: { currency: "CHF", min_amount: 0, max_amount: 50 } };
    expect(label([range])).toBe("Free");
    expect(label([range, chf(30)])).toBe("Free or from CHF 30");
  });

  it("prefers tickets on sale to waiting lists and later sales", () => {
    expect(label([chf(0, "waitlist"), chf(30, "available")])).toBe("CHF 30");
    expect(label([chf(20, "coming_soon"), chf(30)])).toBe("CHF 30");
    expect(label([chf(20, "coming_soon"), chf(30, "sold_out")])).toBe("CHF 20");
  });

  it("leaves out tickets nobody can buy any more", () => {
    expect(label([chf(20, "ended"), chf(30)])).toBe("CHF 30");
    expect(label([chf(20, "sold_out"), chf(30)])).toBe("CHF 30");
    expect(label([chf(20, "sold_out"), chf(30, "ended")])).toBe("Sold out");
    expect(label([chf(20, "ended")])).toBeNull();
  });

  it("does not compare amounts of different currencies", () => {
    expect(label([chf(30), { price: { currency: "JPY", amount: 5 } }])).toBe(
      "From CHF 30",
    );
  });
});

describe("formatEventPrice", () => {
  it("shows cents only where there are any", () => {
    expect(formatEventPrice(12, "USD", "en")).toBe("$12");
    expect(formatEventPrice(12.5, "USD", "en")).toBe("$12.50");
  });

  it("still shows a currency Intl does not accept", () => {
    expect(formatEventPrice(30, "francs", "en")).toBe("30 francs");
  });
});
