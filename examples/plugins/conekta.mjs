// Conekta Payment Gateway, cash payments
import { shop } from "./woo.mjs";

export const { start, paid } = shop("conekta_cash", {
  billing_country: "MX",
  billing_state: "DF",
  billing_city: "CDMX",
  billing_postcode: "01000",
});
export const webhook = "/?wc-api=wc_conekta_cash";

const list = (data) => ({ object: "list", has_more: false, total: data.length, data });
const view = (p) => ({
  id: p.id,
  object: "order",
  livemode: false,
  amount: p.amount,
  amount_refunded: 0,
  currency: p.currency,
  payment_status: { paid: "paid", canceled: "canceled" }[p.status] ?? "pending_payment",
  metadata: p.metadata,
  created_at: p.created,
  updated_at: p.created,
  charges: list([
    {
      id: "ch_" + p.id,
      object: "charge",
      livemode: false,
      amount: p.amount,
      currency: p.currency,
      order_id: p.id,
      status: p.status === "paid" ? "paid" : "pending_payment",
      paid_at: p.status === "paid" ? p.created : undefined,
      payment_method: { object: "cash_payment", type: "cash", reference: "93000262276908" },
    },
  ]),
});
const event = (object, type = "order.paid") => ({
  body: { object: "event", type, livemode: false, data: { object } },
});
// The server adds up the order itself
const sum = (b) =>
  b.line_items.reduce((s, l) => s + l.unit_price * l.quantity, 0) +
  [...(b.shipping_lines ?? []), ...(b.tax_lines ?? [])].reduce((s, l) => s + l.amount, 0) -
  (b.discount_lines ?? []).reduce((s, l) => s + l.amount, 0);

export const provider = {
  hosts: ["api.conekta.io"],
  api({ method, path, body, create, find }) {
    const [kind, id] = path.split("/").slice(1);
    if (kind === "webhooks") return [200, list([])];
    if (kind !== "orders") return undefined;
    if (method === "POST" && !id)
      return [
        201,
        view(
          create({
            id: "ord_" + Math.random().toString(36).slice(2).padEnd(17, "2").slice(0, 17),
            amount: sum(body),
            currency: body.currency,
            metadata: body.metadata,
            created: Math.floor(Date.now() / 1000),
          }),
        ),
      ];
    const p = find(id);
    return p && [200, view(p)];
  },
  webhook: (p) =>
    p.status === "paid"
      ? event(view(p))
      : p.status === "canceled"
        ? event(view(p), "order.canceled")
        : undefined,
  forge: (p) => [["order.paid", event({ ...view(p), payment_status: "paid" })]],
  // A paid Conekta order, sent again with another shop order written into its metadata
  swap: (other, p) =>
    event({
      ...view(other),
      metadata: { ...other.metadata, reference_id: p.metadata.reference_id },
    }),
};
