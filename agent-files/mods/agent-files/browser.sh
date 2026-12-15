#!/bin/sh
# One explicit click. Neither paths nor HTML are ever part of a command string.
set -eu
umask 077
data=$1 machine=$2 file=$3
shift 3
case "$file" in /*|'~/'*) ;; *) exit 10 ;; esac
case "$file" in *.[hH][tT][mM]|*.[hH][tT][mM][lL]) ;; *) exit 10 ;; esac

if [ -n "$machine" ]; then
  [ "$#" -gt 0 ] || exit 11
  cache=$data/pages
  mkdir -p "$cache" || exit 13
  # Remove only old snapshots inside our own cache.
  (cd "$cache" && find . -depth -maxdepth 2 -mtime +0 \( \
    \( -type f -path './page.????????/index.html' -delete \) -o \
    \( -type d -path './page.????????' -empty -delete \) \)) 2>/dev/null || :
  dir=$(mktemp -d "$cache/page.XXXXXXXX") || exit 13
  trap 'rm -f "$dir/index.html"; rmdir "$dir" 2>/dev/null || :' EXIT
  hc exec --on "$machine" --timeout 15 -- sh -c '
    set -eu
    unset CDPATH
    expand() {
      case "$1" in "~/"*) printf "%s/%s" "$HOME" "${1#??}" ;; /*) printf "%s" "$1" ;; *) return 1 ;; esac
    }
    file=$(expand "$1") || exit 10
    shift
    cd -P "${file%/*}/" || exit 10
    item=./${file##*/}
    [ -f "$item" ] && [ ! -L "$item" ] && [ -r "$item" ] || exit 10
    for root do
      base=$(expand "$root") || continue
      case "$PWD/" in "${base%/}/"*) exec head -c 8388608 "$item" ;; esac
    done
    exit 11
  ' sh "$file" "$@" >"$dir/index.html" || exit "$?"
  file=$dir/index.html
  # hc exec can succeed with truncated stdout at its 8 MiB boundary.
  [ "$(wc -c <"$file")" -lt 8388608 ] || exit 12
else
  case "$file" in /*) ;; *) exit 10 ;; esac
  [ -f "$file" ] && [ ! -L "$file" ] && [ -r "$file" ] || exit 10
fi
[ -s "$file" ] || exit 15

case "$(uname -s)" in
  Darwin)
    # Ask Launch Services which browser handles HTTPS. The HTML editor can differ.
    browser=$(/usr/bin/osascript -l JavaScript -e '
      ObjC.import("AppKit")
      const url = $.NSURL.URLWithString("https://example.invalid/")
      const app = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL(url)
      ObjC.unwrap($.NSBundle.bundleWithURL(app).bundleIdentifier)
    ') || exit 14
    [ -n "$browser" ] && /usr/bin/open -b "$browser" "$file" || exit 14 ;;
  Linux) xdg-open "$file" || exit 14 ;;
  *) exit 14 ;;
esac
trap - EXIT
