let shop;
export const webhook = "/webhook";
export const webhookSecret = "whsec_demo";

export async function start({ browser, big }) {
  shop = browser;
  const form = big ? { item: "laptop", amount: 99000 } : { item: "sticker", amount: 500 };
  const page = await browser.post("/buy", form);
  return JSON.parse(page.text).id;
}

export const paid = async (id) => (await shop.json("GET", "/orders/" + id)).paid;
