import { Browser, env } from "falsepaid";

const api = "/ghost/api/admin/";
const admin = new Browser(env.URL);
await admin.json("POST", api + "session/", { username: env.EMAIL, password: env.PASSWORD });

export async function start({ browser, big }) {
  const email = `m${Math.random()}@x.test`;
  await browser.json("POST", "/members/api/create-stripe-checkout-session/", {
    tierId: big ? env.BIG : env.SMALL,
    cadence: "month",
    customerEmail: email,
    successUrl: env.URL + "/ok",
    cancelUrl: env.URL + "/no",
  });
  return email;
}

export async function paid(email) {
  const filter = encodeURIComponent(`email:'${email}'`);
  const { members } = await admin.json("GET", api + "members/?filter=" + filter);
  return members[0]?.status === "paid";
}
