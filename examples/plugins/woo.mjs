// What the WooCommerce connection files share: the classic checkout, and the order status
import { Browser, env } from "falsepaid";

const login = Buffer.from("root:" + env.PASSWORD).toString("base64");
const admin = new Browser(env.URL, { authorization: "Basic " + login });

export const shop = (method, place) => ({
  async start({ browser, big }) {
    await browser.get(`/?add-to-cart=${big ? env.BIG : env.SMALL}&quantity=1`);
    const buyer = {
      billing_first_name: "b",
      billing_last_name: "b",
      billing_address_1: "s 1",
      billing_phone: "2135550100",
      billing_email: "b@x.test",
      payment_method: method,
      ...place,
    };
    const { data } = await browser.fill("/?page_id=" + env.CHECKOUT, buyer);
    const page = await browser.post("/?wc-ajax=checkout", data);
    const { result, order_id, messages } = JSON.parse(page.text);
    if (result !== "success") throw Error(messages ?? "checkout failed");
    return order_id;
  },
  async paid(id) {
    const { status } = await admin.json("GET", "/?rest_route=/wc/v3/orders/" + id);
    return ["processing", "completed"].includes(status);
  },
});
