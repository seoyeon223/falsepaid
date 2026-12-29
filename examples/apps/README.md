# Connection files for real apps

I ran each of these against a local copy of the app with test products. Put the values from the last column in your `--env` file. `URL` is filled in from `--app`.

| File | App and version | Provider | Values |
|---|---|---|---|
| ghost.mjs | Ghost 6.85.1 | Stripe | `EMAIL`, `PASSWORD`, `SMALL`, `BIG` (tier ids) |
| woocommerce.mjs | WooCommerce, Stripe gateway 11.3.0 | Stripe | `PASSWORD` (application password of `root`), `SMALL`, `BIG` (product ids), `CHECKOUT` (page id of the classic checkout), `WEBHOOK_SECRET` |
| pretix.mjs | pretix, `stable` image of December 2026 | PayPal | `TOKEN` (API token), `SMALL`, `BIG` (item ids); organizer `o`, event `e` |
| odoo.mjs | Odoo 20.0 | Mollie | `DB`, `LOGIN`, `PASSWORD`, `COUNTRY` (id), `SMALL`, `BIG` (`{ product_template_id, product_id }`) |
| vendure.mjs | Vendure 3.5.6 | Mollie | `LOGIN`, `PASSWORD` |
| youngcart.mjs | YoungCart (gnuboard) 5.6.69 | Toss Payments | `DB_CONTAINER`; products `it5` (5,000) and `it99` (99,000) |
| fossbilling.mjs | FOSSBilling 0.8.3, 0.8.4, 0.8.8 | PayPal (IPN), Stripe | `TOKEN` (API key of `admin`), `CLIENT` (client id), `GATEWAY`, `STRIPE` (gateway ids; the same number tests Stripe), `SECRET` (webhook secret); invoices readable by link |
| evershop.mjs | EverShop 2.4.0 | Stripe | `LOGIN`, `PASSWORD` (admin), `WEBHOOK_SECRET`; products `cheap`, `dear` and `sticker` that need no shipping |
| ghostfolio.mjs | Ghostfolio 3.3.0, 3.4.0 | Stripe | none |
| n8n.mjs | n8n 2.23.4, 2.24.0 | Stripe | `EMAIL`, `PASSWORD`; an active workflow with a Stripe trigger |
| tastyigniter.mjs | TastyIgniter payment extension 4.3.0, 4.3.1 | Mollie | `CONTAINER` |

Having a file here says nothing about how safe an app is.
