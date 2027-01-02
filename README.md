# falsepaid

Tests whether your app can be tricked into marking an order as paid when it wasn't.

You run your app locally, falsepaid stands in for Stripe, PayPal, Mollie or Toss Payments, and then it places orders and cheats: forged webhooks, one payment reused for two orders, a $5 payment on a $990 order. After each attempt it looks up the order in your app and reports whether it went through as paid.

To see it work, you need Node 20+ and about ten seconds:

```
$ npx github:seoyeon223/falsepaid demo

== examples/demo/shop.mjs, careless version
ok       A normal payment completes the order
         A normal payment took 10 ms. Each check waits up to 3000 ms.
ok       A normal payment still works at the end
HOLE     Forged webhook without a signature
HOLE     Forged webhook signed with a wrong secret
HOLE     Forged webhook signed with an empty secret
HOLE     Forged webhook signed with a common default secret
blocked  Claim success without paying
blocked  Claim success with a made-up payment id
blocked  Cancel the payment, then claim success
HOLE     Finish with a payment that has not arrived yet
HOLE     Use one payment for a second order
HOLE     Finish an expensive order with a cheap payment
HOLE     Lower the amount before paying
HOLE     Pay the same number in a weaker currency
HOLE     Order a negative or fractional quantity (the order was for 0.01 of the product)
HOLE     Get the expensive product at the price of a cheap one (the page sent "amount" of the cheap product)
```

The demo then runs the same checks on a fixed copy of the shop, where all of them are blocked.

## Checks

- Webhooks with no signature, a wrong secret, an empty secret, or a default like `whsec_test`. The last two catch apps where the secret was never configured.
- Opening the success URL without paying.
- Opening it with a made-up payment id, or with none.
- Cancelling the payment, then reporting success. The provider's genuine message about the cancelled payment is sent too.
- Reporting success after the card was declined.
- Slow payment methods on Stripe, Mollie and PayPal, such as a bank debit: the checkout is finished but the money hasn't arrived.
- Using one payment for two orders: one after the other, the wrong order first, and both at the same moment.
- Paying for a cheap order and using that payment on an expensive one.
- Changing the amount in the request before paying, or the currency (99 rupiah instead of 99 dollars).
- Ordering a negative or fractional quantity, such as a laptop and -2 stickers.
- Mixing up two products: the page sends the laptop's id with the sticker's price id (needs `item`, see below).
- PayPal button payments (IPN): paying into the attacker's own PayPal account.
- Adding items after the payment has started, or right after it was made (needs `enlarge`, see below).
- Confirming one payment several times, or receiving one webhook several times, to collect credits or days more than once (needs `value`). This includes the webhook and the success page arriving at the same moment.

A normal payment runs before and after all this. If the first one fails, nothing else runs, since "blocked" would mean nothing in an app where payments don't work at all. If the last one fails, the blocked results are changed to unknown.

## Using it on your app

```
npm install --save-dev github:seoyeon223/falsepaid
```

The app has to run on your machine or a private network. Public addresses are refused.

### Pointing the app at the fake provider

If the app runs in Docker on Linux, this prints the flags you need:

```
docker run $(npx falsepaid docker --listen 127.0.0.9) your-app
```

They map the providers' hostnames to your machine and mount a test CA so TLS works. The CA is generated locally, only covers those hostnames, and its private key is deleted once the certificate is signed. The flags also turn on `--network host`. Use them for throwaway containers.

If you can change the API base URL instead (the official Stripe SDKs allow it), set it to `http://127.0.0.1:4010` and pass `--http 4010` rather than `--listen` from here on.

Some apps call the provider during setup, for example to register a webhook. Keep the fake provider running while you do that, and stop it before running the checks:

```
sudo npx falsepaid serve --listen 127.0.0.9
```

`sudo` is there because of port 443.

### Writing connect.mjs

falsepaid can't guess how your app takes orders, so you write two functions: one that places an order and starts the payment, one that says whether an order is paid.

```js
import { Browser, env } from "falsepaid";

const admin = new Browser(env.URL, { authorization: "Bearer " + env.ADMIN_TOKEN });

export async function start({ browser, big }) {
  await browser.submit("/products/" + (big ? "laptop" : "sticker"), { quantity: 1 });
  const page = await browser.submit("/checkout", { email: "b@example.test" });
  return page.url.split("/").pop(); // order id
}

export async function paid(order) {
  return (await admin.json("GET", "/api/orders/" + order)).status === "paid";
}
```

When `big` is true, order something more expensive.

`browser` is a small HTTP client that keeps cookies and fills in hidden fields and CSRF tokens when it submits a form. It doesn't run JavaScript. Besides `submit` it has `get`, `post`, `fill`, `json`, `graphql`, `rpc` and `upload`.

You don't have to deal with the payment itself. falsepaid notices the payment your app created, marks it as paid, sends the signed webhook and follows the success URL.

A few apps need more than that:

| Export | Needed when |
|---|---|
| `webhook`, `webhookSecret` | the app doesn't register its own webhook |
| `finish({ browser, order, payment })` | the payment widget reports back through JavaScript, not a redirect |
| `enlarge({ browser, order })` | an order can still grow after payment starts |
| `item(order)` | you want the check that mixes up two products; return what the customer gets, for example the product ids |
| `value(order)` | the customer gets something countable, like credits (return a number) or an expiry date (return the date) |
| `webhookOnly = true` | there's no checkout, only a webhook; `start` gets `intent(amount)` to create a payment |

With Toss Payments, call `toss(orderId, amount, successUrl)` inside `start` where the payment window would open.

[examples/apps](examples/apps) has working files for Ghost, WooCommerce, pretix, Odoo, Vendure, FOSSBilling, EverShop and YoungCart. Most are under 40 lines.

### Another payment company

If your app uses a company other than the four above, export `provider` from connect.mjs and describe it there. `webhook` is then the address in your app that receives the company's messages.

```js
export const webhook = "/webhooks/acme";
export const provider = {
  hosts: ["api.acme.test"],
  // Answers your app's API calls. create() stores a payment, find() looks one up
  api({ method, path, query, body, create, find }) {
    if (method === "POST" && path === "/payments")
      return [201, create({ id: crypto.randomUUID(), amount: body.amount, currency: "EUR", order: body.order })];
    return [200, find(path.split("/").pop())];
  },
  // The genuine webhook about a payment. Its status is open, paid, pending, failed or canceled
  webhook: (p) => ({ body: p, headers: { "x-signature": sign(p) } }),
  // Webhooks that someone without the secret could send, one for each kind the company has
  forge: (p) => [["no signature", { body: { ...p, status: "paid" } }]],
};
```

`amount` is in cents; add `unit: 1` for a currency without them. Two functions are optional: `swap(other, p)` returns the webhook about a paid payment `other`, changed so that it names the order of `p`, and `back(p)` returns the address the customer comes back to. Without `swap`, the checks that use one payment for another order are left out.

Pass the file to `docker` and `serve` as well, so that the certificate covers the company's hosts: `npx falsepaid docker connect.mjs --listen 127.0.0.9`.

### Running the checks

```
sudo npx falsepaid check connect.mjs --app http://127.0.0.1:3000 --listen 127.0.0.9 --env values.json
```

`values.json` holds whatever you want to read from `env`; normal environment variables work too. Add `--json results.json` to save the results.

It exits with 0 if nothing was found, 1 if there's a hole and 2 if some check couldn't run.

When the normal payment fails and you don't know why, set `FALSEPAID_DEBUG=1` to see every request.

## Tested against known bugs

I ran it on releases from before and after a public fix:

| App | Before | After | Bug |
|---|---|---|---|
| Ghostfolio | 3.3.0, found | 3.4.0, blocked | premium without paying |
| n8n, Stripe trigger | 2.23.4, found | 2.24.0, blocked | forged webhooks accepted |
| FOSSBilling, PayPal | 0.8.3, found | 0.8.4, blocked | paying the attacker's PayPal account counts |
| TastyIgniter, Mollie | 4.3.0, found | 4.3.1, blocked | $5 payment completes a $99 order |
| [ecommerce-template](https://github.com/MarcosCamara01/ecommerce-template), Stripe | before e6b364c, found | e6b364c, blocked | expensive product at the price of a cheap one |
| EverShop, Stripe | 2.4.0, found | no fixed release yet | negative quantity lowers the total (CVE-2026-142305) |

Three WooCommerce plugins from payment companies falsepaid doesn't know by itself (Paymob, Conekta and Rede Itaú) are in [examples/plugins](examples/plugins), with what went wrong in each and a script that repeats the runs.

## Known limits

- A clean run means these checks found nothing. It doesn't mean your payment code is safe.
- The fake provider only implements what the apps above use. If yours calls something else, the normal payment fails and nothing else runs.
- Some client libraries ship their own CA list and will reject the test certificate. The Node client for Mollie is one.
- For PayPal Orders, only unsigned webhooks are tried.
- The quantity and mixing checks compare what `start` sends for the two products. They need fields: a quantity written into the text of a GraphQL query is not seen, one in its variables is.
- An app that limits requests (status 429) gets the pause it asks for, so the checks take longer. Turn the limit off if you can.
- The "same moment" attempts, for orders and for credits, depend on timing. An app that passes once may fail on the next run.
- If a result says "blocked" with a note about a server error, check your logs. The app may have crashed rather than refused.

Please only run this on software you host yourself. If you find a bug in someone else's project, tell the maintainers privately before you write about it.

MIT
