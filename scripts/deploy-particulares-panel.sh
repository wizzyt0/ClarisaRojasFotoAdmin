#!/bin/sh
set -eu

target="${HOME:?}/admin.clarisarojasfoto.com"
[ -d "$target/js" ] || {
  printf '%s\n' "No existe el directorio de JavaScript del panel Admin." >&2
  exit 1
}

/bin/cp js/jobs.js js/job-detail.js "$target/js/"
/bin/cp jobs.html job-detail.html "$target/"
