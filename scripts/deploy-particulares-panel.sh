#!/bin/sh
set -eu

target="${HOME:?}/admin.clarisarojasfoto.com"
[ -d "$target/js" ] || {
  printf '%s\n' "No existe el directorio de JavaScript del panel Admin." >&2
  exit 1
}

/bin/cp js/packages.js js/jobs.js "$target/js/"
/bin/cp packages.html jobs.html "$target/"
