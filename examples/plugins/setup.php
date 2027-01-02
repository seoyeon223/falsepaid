<?php
// Run by "wp eval-file": a small shop with two products, and the settings of the plugin under test.
// Every key here is made up. They only ever reach the fake provider.
[$plugin, $hmac] = $args;
update_option( 'woocommerce_coming_soon', 'no' );
update_option( 'woocommerce_default_country', 'US:CA' );
update_option( 'woocommerce_calc_taxes', 'no' );
update_option( 'woocommerce_enable_guest_checkout', 'yes' );

$currency = array( 'paymob-for-woocommerce' => 'EGP', 'conekta-payment-gateway' => 'MXN', 'woo-rede' => 'BRL' );
update_option( 'woocommerce_currency', $currency[ $plugin ] );

if ( 'paymob-for-woocommerce' === $plugin ) {
	$keys = array( 'sec_key' => 'egy_sk_test_x', 'pub_key' => 'egy_pk_test_x', 'api_key' => 'x' );
	update_option( 'woocommerce_paymob-main_settings', $keys + array( 'enabled' => 'yes', 'mode' => 'test', 'empty_cart' => 'no', 'has_items' => 'no', 'debug' => 'no' ) );
	update_option(
		'woocommerce_paymob_settings',
		$keys + array( 'enabled' => 'yes', 'title' => 'Paymob', 'hmac_hidden' => $hmac, 'integration_id' => array( '1' ), 'integration_id_hidden' => '1 : card (Card : EGP : test : no : yes ),' )
	);
	global $wpdb;
	$wpdb->replace(
		$wpdb->prefix . 'paymob_gateways',
		array( 'gateway_id' => 'paymob', 'file_name' => 'class-gateway-paymob.php', 'class_name' => 'Paymob_Gateway', 'checkout_title' => 'Paymob', 'integration_id' => '1', 'is_manual' => '0' )
	);
}
if ( 'conekta-payment-gateway' === $plugin ) {
	update_option(
		'woocommerce_conekta_cash_settings',
		array( 'enabled' => 'yes', 'title' => 'Cash', 'api_key' => 'key_x', 'order_expiration' => 1, 'webhook_url' => site_url( '/?wc-api=wc_conekta_cash' ) )
	);
}
if ( 'woo-rede' === $plugin ) {
	update_option(
		'woocommerce_integration_rede_pix_settings',
		array( 'enabled' => 'yes', 'title' => 'PIX', 'pv' => '1', 'token' => 'x', 'environment' => 'test', 'expiration_count' => '24', 'payment_complete_status' => 'processing' )
	);
}

$product = function ( $name, $price ) {
	$p = new WC_Product_Simple();
	$p->set_name( $name );
	$p->set_regular_price( $price );
	$p->set_virtual( true );
	return $p->save();
};
$page = wp_insert_post( array( 'post_type' => 'page', 'post_status' => 'publish', 'post_title' => 'Classic checkout', 'post_content' => '[woocommerce_checkout]' ) );
update_option( 'woocommerce_checkout_page_id', $page );
[ $password ] = WP_Application_Passwords::create_new_application_password( 1, array( 'name' => 'falsepaid' ) );
echo wp_json_encode(
	array( 'PASSWORD' => $password, 'SMALL' => $product( 'Sticker', '5' ), 'BIG' => $product( 'Laptop', '990' ), 'CHECKOUT' => $page, 'HMAC' => $hmac )
);
