#!/usr/bin/env bash
# Builds the site and packs it for a cPanel "Setup Node.js App" (Passenger) host, or any server
# without build tools. There are no native modules (SQLite runs as WebAssembly on Node 20), so any
# machine can build it; use the Node major version the host runs (20 on cPanel) to be safe:
#
#   npm ci && npm run package:cpanel        ->  dist/bidwell-cpanel.zip
#
# Unzip into the app root on the host. It holds app/ (the standalone server and the only
# node_modules it needs) and server.js, the startup file Passenger runs. node_modules stays out of
# the app root on purpose: cPanel's Node.js selector manages that name itself.
set -euo pipefail
cd "$(dirname "$0")/.."

node_major=$(node -p 'process.versions.node.split(".")[0]')
echo "Building with Node $(node -v) on $(uname -sm)"

# Prices are formatted with this at build time, so it has to be set now, not on the host.
export NEXT_PUBLIC_CURRENCY=${NEXT_PUBLIC_CURRENCY:-GHS}
echo "Currency: $NEXT_PUBLIC_CURRENCY"

rm -rf .next dist
npx next build

out=dist/cpanel
mkdir -p "$out"
cp -r .next/standalone "$out/app"
# Standalone leaves out static assets and public/; the server serves them from these paths.
mkdir -p "$out/app/.next"
cp -r .next/static "$out/app/.next/static"
cp -r public "$out/app/public"
rm -rf "$out/app/data" "$out/app/.env"* "$out/app/public/uploads"
# sharp is only for next/image, which the site doesn't use; it is a native module and 40 MB.
rm -rf "$out/app/node_modules/sharp" "$out/app/node_modules/@img"
test -f "$out/app/node_modules/node-sqlite3-wasm/dist/node-sqlite3-wasm.wasm" || { echo "SQLite .wasm missing from the build" >&2; exit 1; }

# Passenger starts this file; it hands over to Next's standalone server.
cat > "$out/server.js" <<'JS'
// Startup file for cPanel's Node.js app (Passenger). Set DATA_DIR and the other variables in cPanel.
import("./app/server.js");
JS
# The app root's package.json only needs to say which module system server.js uses.
cat > "$out/package.json" <<JSON
{ "name": "bidwell", "private": true, "type": "commonjs", "engines": { "node": "$node_major.x" } }
JSON

(cd "$out" && rm -f ../bidwell-cpanel.zip && zip -qr ../bidwell-cpanel.zip . -x '*.DS_Store')
echo "Packed dist/bidwell-cpanel.zip ($(du -h dist/bidwell-cpanel.zip | cut -f1))"
