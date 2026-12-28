import { Browser, env } from "falsepaid";

const token = Buffer.from("admin:" + env.TOKEN).toString("base64");
const admin = new Browser(env.URL, { authorization: "Basic " + token });
const api = async (method, data) => {
  const r = await admin.json("POST", "/api/admin/" + method, data);
  if (r.error) throw Error(method + " " + r.error.message);
  return r.result;
};

const stripe = env.GATEWAY === env.STRIPE;
const ipn = (order) => `/ipn.php?gateway_id=${env.GATEWAY}&invoice_id=${order}`;
export const webhook = stripe ? "/ipn.php?gateway_id=" + env.GATEWAY : undefined;
export const webhookSecret = env.SECRET;

export async function start({ browser, big }) {
  const items = [{ title: "Hosting", price: big ? 99 : 5, quantity: 1 }];
  const id = await api("invoice/prepare", { client_id: env.CLIENT, items, approve: true });
  const { hash } = await api("invoice/get", { id });
  await browser.get(`/invoice/banklink/${hash}/${env.GATEWAY}`);
  return id;
}

export const paid = async (id) => (await api("invoice/get", { id })).status === "paid";

// Stripe's script sends the customer back to this address
export const finish = stripe
  ? ({ browser, order, payment }) => browser.get(`${ipn(order)}&payment_intent=${payment.id}`)
  : undefined;
