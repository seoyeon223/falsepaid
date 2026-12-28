import { env, sh } from "falsepaid";

const sql = (q) =>
  sh("docker", "exec", env.DB_CONTAINER, "mariadb", "-uroot", "-px", "-N", "g", "-e", q);
const add = (browser, id) =>
  browser.submit("/shop/item.php?it_id=" + id, { sw_direct: 0 }, "cartupdate");
const buy = (browser, picked) =>
  browser.submit("/shop/cart.php", { act: "buy", ...picked }, "cartupdate");
const name = { od_name: "b", od_b_name: "b", od_pwd: "pw1234", od_email: "b@x.test" };
const phone = { od_tel: "0212345678", od_hp: "01012345678", od_b_tel: "0212345678" };
const address = { od_zip: "04524", od_addr1: "서울", od_b_zip: "04524", od_b_addr1: "서울" };
const card = { od_settle_case: "신용카드", od_temp_point: 0, od_b_hp: "01012345678" };

export async function start({ browser, big, toss }) {
  await add(browser, big ? "it99" : "it5");
  await buy(browser, { "ct_chk[0]": 1 });
  const amount = big ? 99000 : 5000;
  const buyer = { ...name, ...phone, ...address, ...card, good_mny: amount, amountValue: amount };
  const { data } = await browser.fill("/shop/orderform.php", buyer, "orderformupdate");
  await browser.post("/shop/ajax.orderdatasave.php", data);
  toss(data.orderId, amount, "/shop/toss/returnurl.php");
  return { id: data.orderId, items: 1 };
}

export async function paid({ id, items }) {
  const rows = await sql(
    `select count(*) from yc5_order join yc5_cart using (od_id)
     where od_id = '${id}' and od_status = '입금' and od_misu <= 0`,
  );
  return +rows === items;
}

export async function enlarge({ browser, order }) {
  await add(browser, "it99");
  await buy(browser, { "ct_chk[0]": 1, "ct_chk[1]": 1 });
  order.items = 2;
}
