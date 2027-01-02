// Paymob for WooCommerce
import crypto from "node:crypto";
import { env } from "falsepaid";
import { shop } from "./woo.mjs";

export const { start, paid } = shop("paymob", {
  billing_country: "EG",
  billing_state: "EGC",
  billing_city: "Cairo",
  billing_postcode: "11511",
});
export const webhook = "/?wc-api=paymob_callback";

const at = (query) => webhook + "&" + new URLSearchParams(query);
// A transaction, as the webhook describes it
const view = (p) => ({
  id: p.number,
  pending: p.status === "pending",
  amount_cents: p.amount,
  success: p.status === "paid",
  is_auth: false,
  is_capture: false,
  is_standalone_payment: true,
  is_voided: false,
  is_refunded: false,
  is_void: false,
  is_refund: false,
  is_3d_secure: true,
  integration_id: 1,
  has_parent_transaction: false,
  order: { id: p.number + 1, merchant_order_id: p.reference },
  created_at: "2030-01-01T12:00:00.000000",
  currency: p.currency,
  error_occured: false,
  owner: 1,
  source_data: { pan: "2346", type: "card", sub_type: "MasterCard" },
});
// The fields that Paymob signs, in its order
const sign = (t) =>
  crypto
    .createHmac("sha512", env.HMAC)
    .update(
      [
        ...["amount_cents", "created_at", "currency", "error_occured", "has_parent_transaction"],
        ...["id", "integration_id", "is_3d_secure", "is_auth", "is_capture", "is_refunded"],
        ...["is_standalone_payment", "is_voided"],
      ]
        .map((k) => t[k])
        .concat(t.order.id, t.owner, t.pending, Object.values(pick(t.source_data)), t.success)
        .join(""),
    )
    .digest("hex");
const pick = ({ pan, sub_type, type }) => ({ pan, sub_type, type });
const transaction = (obj, hmac) => ({
  url: hmac === undefined ? webhook : at({ hmac }),
  body: { type: "TRANSACTION", obj },
});
// The older notification about a whole intention. Its signature is in the body
const intention = (p, hmac) => ({
  body: {
    intention: {
      id: p.id,
      intention_detail: { amount: p.amount },
      extras: { creation_extras: { merchant_intention_id: p.reference } },
    },
    transaction: { ...view({ ...p, status: "paid" }) },
    hmac,
  },
});

// What the account of the shop offers
const CARD = {
  id: 1,
  gateway_type: "VPC",
  integration_type: "online",
  integration_name: "card",
  currency: "EGP",
  is_auth: false,
  is_live: false,
  is_standalone: false,
  installments: null,
};

export const provider = {
  hosts: ["accept.paymob.com"],
  api({ method, path, body, create }) {
    if (path === "/api/auth/tokens") return [201, { token: "t" }];
    if (path === "/api/auth/hmac_secret/get_hmac") return [200, { hmac_secret: env.HMAC }];
    if (path === "/api/ecommerce/integrations") return [200, { results: [CARD] }];
    if (path === "/api/ecommerce/gateways") return [200, { result: [] }];
    if (method !== "POST" || !path.startsWith("/v1/intention")) return undefined;
    const p = create({
      id: "pi_test_" + crypto.randomBytes(16).toString("hex"),
      number: crypto.randomInt(1e8, 1e9),
      amount: body.amount,
      currency: body.currency,
      reference: body.special_reference,
    });
    return [
      201,
      {
        id: p.id,
        client_secret: "egy_csk_test_" + p.number,
        intention_order_id: p.number + 1,
        intention_detail: { amount: p.amount, currency: p.currency },
        payment_keys: [{ integration: 1, key: "k" }],
      },
    ];
  },
  webhook: (p) => transaction(view(p), sign(view(p))),
  forge: (p) => {
    const t = { ...view(p), success: true };
    const subscription = { ...t, payment_key_claims: { subscription_plan_id: 1 } };
    return [
      ["transaction without a signature", transaction(t)],
      ["transaction with a wrong signature", transaction(t, "0".repeat(128))],
      ["subscription transaction without a signature", transaction(subscription)],
      ["intention with a wrong signature", intention(p, "0".repeat(128))],
    ];
  },
};
