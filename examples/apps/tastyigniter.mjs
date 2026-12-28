import { env, sh } from "falsepaid";

const php = async (code) => {
  const out = await sh(
    "docker",
    "exec",
    env.CONTAINER,
    "php",
    "artisan",
    "tinker",
    "--execute",
    code,
  );
  return out.split("\n").pop().trim();
};

export const start = ({ big }) =>
  php(`$o = new Igniter\\Cart\\Models\\Order;
    $o->forceFill(['first_name' => 'a', 'last_name' => 'b', 'email' => 'a@example.com',
      'telephone' => '1', 'location_id' => 1, 'total_items' => 1, 'cart' => '', 'comment' => '',
      'payment' => 'mollie', 'order_type' => 'collection', 'order_date' => now(),
      'order_time' => '12:00', 'order_total' => ${big ? 99 : 5}, 'status_id' => 0,
      'ip_address' => '127.0.0.1', 'user_agent' => 'x'])->save();
    $p = Igniter\\PayRegister\\Models\\Payment::firstWhere('code', 'mollie');
    $p->applyGatewayClass();
    $p->processPaymentForm([], $p, $o->fresh());
    echo "\\n".$o->order_id;`);

export const paid = async (id) =>
  (await php(
    `echo "\\n".(int)Igniter\\Cart\\Models\\Order::find(${id})->isPaymentProcessed();`,
  )) === "1";
