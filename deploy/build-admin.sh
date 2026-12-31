#!/bin/bash
# Builds the admin app for our own server. Usage: build-admin.sh <path to B1Admin> <output folder>
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); cd "$1"; out="$2"
# "selfhost" matters for privacy: any other stage reports errors, personal details and screen recordings to ChurchApps' own Sentry account.
REACT_APP_STAGE=selfhost VITE_BASE_PATH=/admin/ VITE_CGMI_CORE_URL=/cgmi-api NODE_OPTIONS=--max-old-space-size=3500 node_modules/.bin/vite build --outDir "$out" --emptyOutDir
rm -rf "$out/images/b1admin-demo.gif" "$out/images/demo"
cp -r "$here/fonts" "$out/fonts"
# The build strips this notice out of the map code, and its licence asks for it to be kept.
cp node_modules/leaflet/LICENSE "$out/leaflet-license.txt"
# Compress once here, harder than a server could on every request.
node - "$out" <<'JS'
const fs = require("fs"), path = require("path"), z = require("zlib");
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
for (const f of walk(process.argv[2]).filter((f) => /\.(js|css|json|svg|html)$/.test(f))) {
  const b = fs.readFileSync(f);
  if (b.length < 1000) continue;
  fs.writeFileSync(f + ".br", z.brotliCompressSync(b, { params: { [z.constants.BROTLI_PARAM_QUALITY]: 10, [z.constants.BROTLI_PARAM_SIZE_HINT]: b.length } }));
  fs.writeFileSync(f + ".gz", z.gzipSync(b, { level: 9 }));
}
JS
