#!/bin/sh
set -eu
umask 077

work=$(mktemp -d "${TMPDIR:-/tmp}/clarisa-https.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
"${OPENSSL_BIN:-openssl}" req -x509 -newkey rsa:2048 -nodes -days 1 \
  -keyout "$work/key.pem" -out "$work/cert.pem" -subj '/CN=127.0.0.1' \
  -addext 'subjectAltName=IP:127.0.0.1' > "$work/openssl.log" 2>&1 || {
  printf '%s\n' 'No se pudo generar el certificado HTTPS de prueba.' >&2
  exit 1
}

export CLARISA_STAGING_TLS_CERT="$work/cert.pem"
export CLARISA_STAGING_TLS_KEY="$work/key.pem"
export NODE_EXTRA_CA_CERTS="$work/cert.pem"
cd "$root"
node private-gallery-demo/test-auth-pilot.mjs --integrated --controls --staging --https "$@"
