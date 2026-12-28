import { Browser, env } from "falsepaid";

const admin = new Browser(env.URL, { authorization: "Token " + env.TOKEN });
const orders = "/api/v1/organizers/o/events/e/orders/";
export const webhook = env.URL + "/_paypal/webhook/";

export async function start({ browser, big }) {
  const { code, secret } = await admin.json("POST", orders, {
    email: "b@x.test",
    locale: "en",
    sales_channel: "web",
    positions: [{ item: big ? env.BIG : env.SMALL }],
  });
  await browser.get(`/o/e/order/${code}/${secret}/`);
  await browser.json("POST", `/o/e/paypal2/${code}/${secret}/xhr/`, {});
  return { code, page: `/o/e/order/${code}/${secret}/pay/change` };
}

export async function finish({ browser, order, payment }) {
  const next = await browser.submit(order.page, {
    payment: "paypal",
    payment_paypal_wallet_oid: payment.id,
  });
  if (next.url.includes("confirm")) await browser.submit(next, {}, "");
}

export async function paid({ code }) {
  return (await admin.json("GET", orders + code + "/")).status === "p";
}
