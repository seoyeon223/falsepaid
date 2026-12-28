# falsepaid

**Does your app mark orders as paid that nobody paid for?** [한국어](README.ko.md)

falsepaid buys things from your app the way a customer would, but it controls the payment provider. It then tries what an attacker would try: a forged webhook, one payment for two orders, a cheap payment for an expensive order. After each try it asks your app one question: *is this order paid?*

Code scanners rarely catch these mistakes, because every line looks fine on its own. What is missing is a comparison.

```
$ npx github:seoyeon223/falsepaid demo

== examples/demo/shop.mjs, careless version
ok       A normal payment completes the order
HOLE     Forged webhook without a signature
HOLE     Forged webhook signed with a wrong secret
HOLE     Forged webhook signed with an empty secret
blocked  Claim success without paying
HOLE     Use one payment for a second order
HOLE     Finish an expensive order with a cheap payment
HOLE     Lower the amount before paying
```

The demo needs Node.js 20 or newer and takes about ten seconds. There is nothing else to install.

## What it checks

| Check | The mistake it finds |
|---|---|
| Forged webhook (no signature, wrong secret, empty secret) | The webhook is not verified, or an unset secret is accepted |
| Claim success without paying | Reaching the success page is taken as proof of payment |
| Claim success after the card was declined | The browser's word is trusted, or a failed charge counts |
| Use one payment for a second order | Nobody checks whether the payment was used before |
| Finish an expensive order with a cheap payment | The payment is not compared with the order |
| Lower the amount before paying | The browser decides the price |
| Add items after the payment started | The amount is not compared again at the end (optional) |
| Confirm one payment many times | Credits or days are added more than once (optional) |

It speaks Stripe (Checkout, Payment Intents, webhooks), PayPal Orders v2, Mollie Payments and Toss Payments.

**A result can be trusted only if payments work.** So the first and the last thing it does is a normal payment. If the first one fails, no attack runs. If the last one fails, every "blocked" becomes "unknown".

## Check your own app

```
npm install --save-dev github:seoyeon223/falsepaid
```

### 1. Point the app at the fake provider

The app must run on your computer or a private network. falsepaid refuses everything else.

**In Docker (Linux).** This prints options that send the providers' host names to your computer and make the container trust a test certificate:

```
docker run $(npx falsepaid docker --listen 127.0.0.9) your-app
```

The certificate authority is made on your computer, is valid for the providers' host names only, and its key is deleted right away. The options set `--network host`, and the test certificate is meant for test containers only.

**With a changeable provider URL.** The official Stripe libraries let you set the API host. Use `http://127.0.0.1:4010` there and add `--http 4010` below instead of `--listen`.

If the app talks to the provider while you set it up (to register a webhook or create products), keep the fake provider running meanwhile and stop it before the check:

```
sudo npx falsepaid serve --listen 127.0.0.9
```

Port 443 needs `sudo` on most systems.

### 2. Write a connection file

falsepaid does not know how your app takes orders. You tell it with two functions:

```js
// connect.mjs
import { Browser, env } from "falsepaid";

const admin = new Browser(env.URL, { authorization: "Bearer " + env.ADMIN_TOKEN });

// Make an order and begin paying. Return whatever identifies the order
export async function start({ browser, big }) {
  await browser.submit("/products/" + (big ? "laptop" : "sticker"), { quantity: 1 });
  const page = await browser.submit("/checkout", { email: "b@example.test" });
  return page.url.split("/").pop();
}

// Does the app count this order as paid?
export async function paid(order) {
  return (await admin.json("GET", "/api/orders/" + order)).status === "paid";
}
```

The rest happens by itself: it finds the payment that your app created, "pays" it, sends the signed webhook and returns to your success page.

- `browser` keeps cookies and sends forms with their hidden fields and CSRF tokens. It has `get`, `post`, `submit`, `fill`, `json`, `graphql`, `rpc` and `upload`. It does not run scripts.
- `big` asks for a more expensive order.

Some apps need one of these as well:

| Export | When |
|---|---|
| `webhook`, `webhookSecret` | The app does not register its webhook at the provider by itself |
| `finish({ browser, order, payment })` | The payment window reports back through page code instead of a redirect |
| `enlarge({ browser, order })` | An order can grow after the payment started |
| `value(order)` | The benefit is a number, such as credits or an expiry date |
| `webhookOnly = true` | There is no payment page. `start` then gets `intent(amount)` to make a payment |

For Toss Payments, `start` gets `toss(orderId, amount, successUrl)`, which stands for the payment window.

There are working files for real apps in [examples/apps](examples/apps). The files for the six shops and ticket or membership systems are 20 to 41 lines long.

### 3. Run it

```
sudo npx falsepaid check connect.mjs --app http://127.0.0.1:3000 --listen 127.0.0.9 --env values.json
```

`--env` is a JSON file with values for `env`, and `env` also has your environment variables. `--json results.json` writes the results to a file. The exit code is 0 if no hole was found, 1 if there is one, and 2 if something could not be checked, so it also works in CI.

If the normal payment fails, `FALSEPAID_DEBUG=1` prints every request.

## Has it found real holes?

It was tried on public fixes: the version before the fix, and the version after it.

| App | Before | After | Hole |
|---|---|---|---|
| Ghostfolio | 3.3.0: found | 3.4.0: blocked | Premium without paying |
| n8n (Stripe trigger) | 2.23.4: found | 2.24.0: blocked | Forged webhooks accepted |
| TastyIgniter (Mollie) | 4.3.0: found | 4.3.1: blocked | A $5 payment finished a $99 order |

## Limits

- No hole found means only that these checks found none.
- The provider is an imitation. It covers what the tested apps use. If your app calls something it does not know, the normal payment fails and you will see it.
- Some client libraries bring their own certificate list and do not accept the test certificate.
- PayPal webhooks are tried without a signature only.
- "Blocked" with the note about a server error can mean that the app crashed by luck. Look at its log.

## Use it on your own apps

falsepaid is for apps that you run yourself. It never contacts a real payment provider and refuses addresses on the internet. If you find a hole in someone else's software, report it to the maintainers privately first.

MIT license.
