import { Browser, env } from "falsepaid";

const admin = new Browser(env.URL);
const login = { db: env.DB, login: env.LOGIN, password: env.PASSWORD };
await admin.rpc("/web/session/authenticate", login);
const call = (model, method, args, kwargs = {}) =>
  admin.rpc("/web/dataset/call_kw", { model, method, args, kwargs });
const read = async (model, domain, fields) =>
  (await call(model, "search_read", [domain, fields], { limit: 1, order: "id desc" }))[0];

export async function start({ browser, big }) {
  await browser.rpc("/shop/cart/add", { ...(big ? env.BIG : env.SMALL), quantity: 1 });
  const { id } = await read("sale.order", [["website_id", "!=", false]], ["id"]);
  const buyer = { name: "B", email: "b@x.test", phone: "+3225551234", street: "s 1" };
  const address = { city: "Brussels", zip: "1000", country_id: env.COUNTRY };
  const [who] = [await call("res.partner", "create", [{ ...buyer, ...address }])].flat();
  const to = { partner_id: who, partner_invoice_id: who, partner_shipping_id: who };
  await call("sale.order", "write", [[id], to]);
  await browser.get("/shop/payment");
  const so = await read("sale.order", [["id", "=", id]], ["amount_total", "access_token"]);
  const card = await read(
    "payment.method",
    [
      ["code", "=", "card"],
      ["provider_id.code", "=", "mollie"],
    ],
    ["provider_id"],
  );
  await browser.rpc("/shop/payment/transaction/" + id, {
    access_token: so.access_token,
    amount: so.amount_total,
    provider_id: card.provider_id[0],
    payment_method_id: card.id,
    token_id: null,
    flow: "redirect",
    tokenization_requested: false,
    landing_route: "/shop/payment/validate",
  });
  return id;
}

export const paid = async (id) =>
  (await read("sale.order", [["id", "=", id]], ["state"])).state === "sale";

export const enlarge = ({ browser }) => browser.rpc("/shop/cart/add", { ...env.BIG, quantity: 1 });
