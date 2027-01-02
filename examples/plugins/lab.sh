#!/bin/sh
# Installs one version of a plugin in a throwaway shop and runs falsepaid on it.
#   sh lab.sh <connection file> <plugin slug> <plugin version>
# The shop, its database and the fake provider share a Docker network without internet access, so
# nothing can reach a real shop or a real payment company.
set -eu
file=$1 slug=$2 version=$3 woo=${WOO:-11.4.2}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
id=fp-$slug-$(echo "$version" | tr . -)
work=${WORK:-/tmp/falsepaid-lab}
out=$work/$id
mkdir -p "$work/zips" "$out" && chmod 777 "$out"

clean() {
  docker rm -f -v "$id-db" "$id-wp" "$id-fp" >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
}
clean
[ -n "${KEEP:-}" ] || trap clean EXIT

for p in "woocommerce.$woo" "$slug.$version"; do
  [ -s "$work/zips/$p.zip" ] ||
    curl -fsS -o "$work/zips/$p.zip" "https://downloads.wordpress.org/plugin/$p.zip"
done

docker network create --internal "$id" >/dev/null
docker run -d --name "$id-db" --network "$id" --network-alias db \
  -e MARIADB_ROOT_PASSWORD=x -e MARIADB_DATABASE=wp mariadb:11 >/dev/null

# The certificate has to exist before the shop starts, because the shop trusts it
fp="node /falsepaid/bin/falsepaid.mjs"
mount="-v $root:/falsepaid:ro -v $out:/work -w /work -e HOME=/work"
docker run --rm $mount --network none node:22 $fp docker "/falsepaid/examples/plugins/$file" >"$out/flags"
aliases=$(grep -o -- '--add-host [^:]*' "$out/flags" | sed 's/--add-host/--network-alias/')
docker run -d --name "$id-fp" --network "$id" $aliases $mount node:22 \
  $fp serve "/falsepaid/examples/plugins/$file" --listen 0.0.0.0 >/dev/null

bundle=$out/.falsepaid/bundle.pem
docker run -d --name "$id-wp" --network "$id" --network-alias shop \
  -v "$bundle:/etc/ssl/certs/ca-certificates.crt:ro" \
  -v "$work/zips:/zips:ro" -v "$here/setup.php:/setup.php:ro" \
  -e WORDPRESS_DB_HOST=db -e WORDPRESS_DB_USER=root -e WORDPRESS_DB_PASSWORD=x \
  -e WORDPRESS_DB_NAME=wp \
  -e WORDPRESS_CONFIG_EXTRA="define('WP_ENVIRONMENT_TYPE','local');define('WP_HTTP_BLOCK_EXTERNAL',false);define('DISABLE_WP_CRON',true);" \
  wordpress:php8.2-apache >/dev/null

wp() {
  docker run --rm --user 33:33 --network "container:$id-wp" --volumes-from "$id-wp" \
    -e HOME=/tmp -e WORDPRESS_DB_HOST=db -e WORDPRESS_DB_USER=root -e WORDPRESS_DB_PASSWORD=x \
    -e WORDPRESS_DB_NAME=wp -e WORDPRESS_CONFIG_EXTRA="define('WP_ENVIRONMENT_TYPE','local');" \
    wordpress:cli-php8.2 php -d memory_limit=512M /usr/local/bin/wp --path=/var/www/html "$@"
}
n=0
until wp core install --url=http://shop --title=Shop --admin_user=root --admin_password=x \
  --admin_email=root@example.test --skip-email >/dev/null 2>"$out/install.log"; do
  n=$((n + 1)) && [ $n -lt 30 ] || { cat "$out/install.log" && exit 1; }
  sleep 2
done
# WordPress has a certificate list of its own
docker exec -u 0 "$id-wp" cp /etc/ssl/certs/ca-certificates.crt \
  /var/www/html/wp-includes/certificates/ca-bundle.crt
wp plugin install "/zips/woocommerce.$woo.zip" "/zips/$slug.$version.zip" --activate >"$out/install.log" 2>&1 || { cat "$out/install.log"; exit 1; }
wp eval-file /setup.php "$slug" "$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')" >"$out/env.json"

docker rm -f "$id-fp" >/dev/null
echo "== $slug $version (WooCommerce $woo)"
code=0
docker run --name "$id-fp" --network "$id" $aliases $mount ${FALSEPAID_DEBUG:+-e FALSEPAID_DEBUG=1} \
  node:22 $fp check "/falsepaid/examples/plugins/$file" --app http://shop --listen 0.0.0.0 \
  --env env.json --json results.json --timeout "${TIMEOUT:-20}" || code=$?
exit $code
