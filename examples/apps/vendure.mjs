import { Browser, env } from "falsepaid";

const admin = new Browser(env.URL);
await admin.graphql(
  "/admin-api",
  `mutation { login(username: "${env.LOGIN}", password: "${env.PASSWORD}") { __typename } }`,
);

export async function start({ browser, big }) {
  const shop = (query, vars) => browser.graphql("/shop-api", query, vars);
  const to = { streetLine1: "s 1", city: "Brussels", postalCode: "1000", countryCode: "BE" };
  const add = await shop(
    `mutation ($to: CreateAddressInput!, $id: ID!, $quantity: Int!) {
    addItemToOrder(productVariantId: $id, quantity: $quantity) { ... on Order { code } }
    setCustomerForOrder(input: { firstName: "b", lastName: "b", emailAddress: "b@x.test" }) {
      __typename
    }
    setOrderShippingAddress(input: $to) { __typename }
    setOrderShippingMethod(shippingMethodId: 1) { __typename }
  }`,
    { to, id: big ? 2 : 1, quantity: 1 },
  );
  await shop(`mutation {
    createMolliePaymentIntent(input: { redirectUrl: "${env.URL}/ok" }) {
      ... on MolliePaymentIntentError { message }
    }
  }`);
  return add.addItemToOrder.code;
}

export async function paid(code) {
  const { orders } = await admin.graphql(
    "/admin-api",
    `{ orders(options: { filter: { code: { eq: "${code}" } } }) { items { state } } }`,
  );
  return orders.items[0].state === "PaymentSettled";
}
