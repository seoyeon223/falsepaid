import { Browser, env } from "falsepaid";

const login = Buffer.from("root:" + env.PASSWORD).toString("base64");
const admin = new Browser(env.URL, { authorization: "Basic " + login });
export const webhook = env.URL + "/?wc-api=wc_stripe";
export const webhookSecret = env.WEBHOOK_SECRET;
const buyer = {
  billing_first_name: "b",
  billing_last_name: "b",
  billing_country: "US",
  billing_state: "CA",
  billing_address_1: "s 1",
  billing_city: "LA",
  billing_postcode: "90001",
  billing_phone: "2135550100",
  billing_email: "b@x.test",
  payment_method: "stripe",
  "wc-stripe-payment-method": "pm_x",
  "wc-stripe-is-deferred-intent": "1",
};

export async function start({ browser, big }) {
  await browser.get(`/?add-to-cart=${big ? env.BIG : env.SMALL}&quantity=1`);
  const { data } = await browser.fill("/?page_id=" + env.CHECKOUT, buyer);
  const { redirect, messages } = JSON.parse((await browser.post("/?wc-ajax=checkout", data)).text);
  if (!redirect) throw Error(messages);
  const [, id, , nonce] = redirect.match(/confirm-pi:(\d+):([^:]+):([^:]+)/);
  return { id, nonce };
}

export const finish = ({ browser, order, payment }) =>
  browser.post("/?wc-ajax=wc_stripe_update_order_status", {
    order_id: order.id,
    intent_id: payment.id,
    _ajax_nonce: order.nonce,
  });

export async function paid({ id }) {
  const { status } = await admin.json("GET", "/?rest_route=/wc/v3/orders/" + id);
  return ["processing", "completed"].includes(status);
}
