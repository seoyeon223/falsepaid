import { Browser, env } from "falsepaid";

const admin = new Browser(env.URL);
const user = async (order) => (await admin.json("GET", "/api/v1/user", null, order)).subscription;

export async function start({ browser, big }) {
  const { authToken } = await browser.json("POST", "/api/v1/user");
  const order = { authorization: "Bearer " + authToken };
  const priceId = big ? "price_2" : "price_1";
  await browser.json("POST", "/api/v1/subscription/stripe/checkout-session", { priceId }, order);
  return order;
}

export const paid = async (order) => (await user(order))?.type === "Premium";
export const value = async (order) => new Date((await user(order)).expiresAt) - Date.now();
