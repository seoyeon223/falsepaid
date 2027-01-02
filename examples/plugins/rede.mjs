// Rede Itaú for WooCommerce (woo-rede), PIX
import { shop } from "./woo.mjs";

export const { start, paid } = shop("integration_rede_pix", {
  billing_country: "BR",
  billing_state: "SP",
  billing_city: "Sao Paulo",
  billing_postcode: "01001-000",
});
export const webhook = "/?rest_route=/redeIntegration/pixListener";

const STATUS = { open: "Pending", paid: "Approved", pending: "Pending", failed: "Denied" };
// The webhook only names a transaction. Rede does not sign it, so the shop has to ask the API
const update = (p) => ({
  body: { events: ["PV.UPDATE_TRANSACTION_PIX"], data: { id: p.id } },
});

export const provider = {
  hosts: ["rl7-sandbox-api.useredecloud.com.br", "sandbox-erede.useredecloud.com.br"],
  api({ method, path, body, create, find }) {
    if (path === "/oauth2/token")
      return [200, { access_token: "t", token_type: "Bearer", expires_in: 1439 }];
    if (method === "POST" && path === "/v2/transactions") {
      const id = String(Date.now()) + Math.floor(Math.random() * 1e6);
      const p = create({ id, amount: +body.amount, currency: "BRL", reference: body.reference });
      return [
        200,
        {
          returnCode: "00",
          returnMessage: "Success.",
          reference: p.reference,
          tid: p.id,
          amount: p.amount,
          qrCodeResponse: {
            dateTimeExpiration: body.qrCode.dateTimeExpiration,
            qrCodeData: "00020126",
            qrCodeImage: "iVBORw0KGgo=",
          },
        },
      ];
    }
    const p = find(path.split("/").pop());
    if (!p) return [404, { returnCode: "78", returnMessage: "Transaction does not exist." }];
    const { id: tid, reference, amount } = p;
    return [200, { authorization: { tid, reference, amount, status: STATUS[p.status] } }];
  },
  webhook: (p) => (p.status === "paid" ? update(p) : undefined),
  forge: (p) => [["PIX update for an unpaid transaction", update(p)]],
};
