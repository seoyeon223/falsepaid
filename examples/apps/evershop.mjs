import { Browser, env } from "falsepaid";

const login = { email: env.LOGIN, password: env.PASSWORD };
const { data } = await new Browser(env.URL).json("POST", "/api/user/tokens", login);
const admin = new Browser(env.URL, { authorization: "Bearer " + data.accessToken });
export const webhook = "/api/stripe/webhook";
export const webhookSecret = env.WEBHOOK_SECRET;

// The products need no shipping. SKUs: cheap, dear, sticker
export async function start({ browser, big }) {
  const items = [
    { sku: big ? "dear" : "cheap", qty: 1 },
    { sku: "sticker", qty: 1 },
  ];
  const email = Math.random().toString(36).slice(2) + "@example.test";
  const { data } = await browser.json("POST", "/api/carts", { items, customer_email: email });
  // It answers without the dashes that it wants to see later
  const cart_id = data.cartId.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
  const { uuid } = data.items.find((x) => x.product_sku === "sticker");
  await browser.json("PATCH", `/api/cart/${cart_id}/items/${uuid}`, { action: "increase", qty: 1 });
  const billingAddress = {
    recipient: "B B",
    address_line_1: "s 1",
    locality: "x",
    administrative_area: "US-NY",
    country: "US",
    postal_code: "10001",
    telephone: "2125550100",
  };
  const order = await browser.json("POST", `/api/carts/${cart_id}/checkout`, {
    cart_id,
    customer: { email, fullName: "B B" },
    billingAddress,
    paymentMethod: "stripe",
  });
  const order_id = order.data.uuid;
  await browser.json("POST", "/api/stripe/paymentIntents", { cart_id, order_id });
  return { order_id, email };
}

export const finish = ({ browser, order, payment }) =>
  browser.get(`/stripe/return?order_id=${order.order_id}&payment_intent=${payment.id}`);

// The admin API finds orders by email address, so every order has its own
async function look({ email }) {
  const { orders } = await admin.graphql(
    "/api/admin/graphql",
    `query ($filters: [FilterInput]) {
      orders(filters: $filters) { items { paymentStatus { code } items { productSku qty } } }
    }`,
    { filters: [{ key: "email", operation: "eq", value: email }] },
  );
  return orders.items[0];
}
export const paid = async (order) => (await look(order)).paymentStatus.code === "stripe_captured";
export const item = async (order) => (await look(order)).items;
