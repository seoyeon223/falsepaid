let shop;
export const webhook = "/webhook";
export const webhookSecret = "whsec_demo";

export async function start({ browser, big }) {
  shop = browser;
  const [item, amount] = big ? ["laptop", 99000] : ["sticker", 500];
  const page = await browser.post("/buy", { item, amount, currency: "usd", quantity: 1 });
  return JSON.parse(page.text).id;
}

const order = (id) => shop.json("GET", "/orders/" + id);
export const paid = async (id) => (await order(id)).paid;
export const item = async (id) => (await order(id)).item;
