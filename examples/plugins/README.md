# Three public payment bugs in WooCommerce plugins, before and after the fix

Each of these plugins had a published bug that let a shopper get an order marked as paid without paying for it. I installed the last version with the bug and the first version without it, and ran the same falsepaid checks on both.

| Plugin | Published bug | Before | After |
|---|---|---|---|
| Paymob for WooCommerce | [CVE-2026-87978](https://www.sentinelone.com/vulnerability-database/cve-2026-87978/) | 4.1.13, found | 4.1.14, blocked |
| Conekta Payment Gateway | [CVE-2026-16738](https://www.sentinelone.com/vulnerability-database/cve-2026-16738/) | 6.2.1, found | 6.2.2, blocked |
| Rede Itaú for WooCommerce | [CVE-2026-92430](https://www.sentinelone.com/vulnerability-database/cve-2026-92430/) | 5.4.6, found | 5.4.7, blocked |

In all six runs a normal payment completed its order before and after the checks, so "blocked" does not just mean that payments were broken. The full output is in [results](results). Tested on 2 January 2027 with WordPress 7.2 and WooCommerce 11.4.2.

## What went wrong

**Paymob.** The plugin checks a signature on its webhooks, but not on every kind. A transaction that claimed to belong to a subscription took a branch without the check. One unsigned request was enough to complete an unpaid order. 4.1.14 checks the signature in that branch too.

```
4.1.13   HOLE     Forged webhook from someone without the secret (subscription transaction without a signature)
4.1.14   blocked  Forged webhook from someone without the secret
```

**Conekta.** The plugin asked Conekta whether the payment was really paid, which stops a plain forgery. But it took the number of the shop order from the webhook itself. A shopper could pay for a 5 peso sticker and then send the webhook again with the number of a 990 peso laptop order. 6.2.2 reads the order number from Conekta's answer, compares the amount, and refuses a payment that was already used.

```
6.2.1    blocked  Forged webhook from someone without the secret
6.2.1    HOLE     Use one payment for a second order
6.2.1    HOLE     Finish an expensive order with a cheap payment
6.2.2    blocked  (all three)
```

**Rede Itaú.** The PIX webhook carries only a transaction number. The plugin completed the order without asking Rede whether the money had arrived. 5.4.7 asks first.

```
5.4.6    HOLE     Forged webhook from someone without the secret (PIX update for an unpaid transaction)
5.4.7    blocked  Forged webhook from someone without the secret
```

## Run it yourself

You need Docker and about two minutes per version.

```
sh examples/plugins/lab.sh paymob.mjs  paymob-for-woocommerce  4.1.13
sh examples/plugins/lab.sh conekta.mjs conekta-payment-gateway 6.2.1
sh examples/plugins/lab.sh rede.mjs    woo-rede                5.4.6
```

The script downloads the plugin from wordpress.org and installs it in a throwaway shop. The shop, its database and the fake payment company share a Docker network without internet access, so no request can reach a real shop or a real payment company. All keys are made up.

## What this does not show

- The bugs were already public, and I knew where they were when I wrote the connection files. This shows that the checks reproduce them and recognise the fix. It does not show how often falsepaid finds unknown bugs.
- The fake Paymob, Conekta and Rede were written from what the plugins send and read, not from the companies' test environments. They cover only the calls that these plugins make.
- Each connection file covers only the checks listed in its results, for one payment method. "Blocked" does not mean that a version is safe in general.
- In the Paymob 4.1.14 run, one of the forged webhooks made the plugin answer with a server error. The order stayed unpaid.
- Paymob, Conekta and Rede have nothing to do with this project.
