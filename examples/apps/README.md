# Connection files for real apps

Each file was run against the version below, on a local copy with test products. `--env` needs the listed values. `URL` is always the `--app` address.

| File | App and version | Provider | Values |
|---|---|---|---|
| ghost.mjs | Ghost 6.85.1 | Stripe | `EMAIL`, `PASSWORD`, `SMALL`, `BIG` (tier ids) |
| woocommerce.mjs | WooCommerce, Stripe gateway 11.3.0 | Stripe | `PASSWORD` (application password of `root`), `SMALL`, `BIG` (product ids), `CHECKOUT` (page id of the classic checkout), `WEBHOOK_SECRET` |
| pretix.mjs | pretix, `stable` image of December 2026 | PayPal | `TOKEN` (API token), `SMALL`, `BIG` (item ids); organizer `o`, event `e` |
| odoo.mjs | Odoo 20.0 | Mollie | `DB`, `LOGIN`, `PASSWORD`, `COUNTRY` (id), `SMALL`, `BIG` (`{ product_template_id, product_id }`) |
| vendure.mjs | Vendure 3.5.6 | Mollie | `LOGIN`, `PASSWORD` |
| youngcart.mjs | 영카트 (gnuboard) 5.6.69 | Toss Payments | `DB_CONTAINER`; products `it5` (5,000) and `it99` (99,000) |
| ghostfolio.mjs | Ghostfolio 3.3.0, 3.4.0 | Stripe | none |
| n8n.mjs | n8n 2.23.4, 2.24.0 | Stripe | `EMAIL`, `PASSWORD`; an active workflow with a Stripe trigger |
| tastyigniter.mjs | TastyIgniter payment extension 4.3.0, 4.3.1 | Mollie | `CONTAINER` |

The files are examples, not a statement about how safe these apps are.
