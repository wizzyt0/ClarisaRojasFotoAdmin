#!/bin/sh
set -eu

target="$HOME/admin.clarisarojasfoto.com"
[ -d "$target" ] || exit 0

mkdir -p "$target/css" "$target/js/vendor/pdfjs"
cp index.html dashboard.html clients.html jobs.html job-detail.html packages.html \
  diplomas.html folders.html follow-ups.html editor-tasks.html print-approvals.html \
  purchasing.html diploma-canva.php "$target/"
cp css/*.css "$target/css/"
cp js/*.js "$target/js/"
cp js/vendor/pdfjs/LICENSE js/vendor/pdfjs/pdf.min.mjs js/vendor/pdfjs/pdf.worker.min.mjs \
  "$target/js/vendor/pdfjs/"
