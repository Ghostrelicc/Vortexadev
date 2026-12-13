#!/usr/bin/env bash
# CDN-proof release download used by the node updater.
#
# The panel is usually published behind a CDN (Cloudflare and friends). Two
# things then go wrong with a plain `curl -fsSL $MASTER/...tar.gz`:
#
#   1. the edge answers with an HTML page — a challenge / "Just a moment" /
#      Access login screen — with HTTP 200, so curl succeeds and `tar` later
#      explodes or, worse, a partial tree gets copied over the install;
#   2. the edge serves a CACHED copy of the previous release, so the update
#      "succeeds" and the node keeps running the old code forever.
#
# `fetch_release <master> <dest>` fixes both: every attempt is cache-busted and
# sent with no-cache headers, the payload is validated as a real gzip tar
# before it is accepted, and if the edge is in the way the download is retried
# straight at the origin (MASTER_DIRECT, or the CDN bypassed via
# PANEL_ORIGIN_IP with --resolve).
#
# Optional inputs (from /etc/default/autoscript-node):
#   MASTER_DIRECT   full origin URL that is NOT behind the CDN
#   PANEL_ORIGIN_IP origin IP for the MASTER hostname (bypasses the CDN)

_fr_log() { printf '[%s] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"; }

# A real release is a gzip stream that tar can list.
_fr_is_release() {
  local f="$1"
  [ -s "$f" ] || return 1
  [ "$(head -c 2 "$f" | od -An -tx1 | tr -d ' \n')" = "1f8b" ] || return 1
  tar -tzf "$f" >/dev/null 2>&1
}

# Recognise an edge interstitial so the failure is reported in plain words
# instead of "gzip: stdin: not in gzip format".
_fr_looks_like_cdn_page() {
  head -c 4096 "$1" 2>/dev/null | tr -d '\0' | grep -qiE \
    '<html|<!doctype|cf-mitigated|just a moment|attention required|cloudflare|access denied|sign in|login'
}

fetch_release() {
  local master="${1%/}" dest="$2"
  local path="/api/public/node-agent.tar.gz"
  local host attempt base rc
  local -a sources=("$master")
  [ -n "${MASTER_DIRECT:-}" ] && sources+=("${MASTER_DIRECT%/}")

  host="$(printf '%s' "$master" | sed -E 's#^[a-z]+://##i; s#[:/].*$##')"

  for base in "${sources[@]}"; do
    for attempt in 1 2 3; do
      rm -f "$dest"
      local -a resolve=()
      # Last attempt on the CDN-fronted URL: go straight to the origin IP so
      # the edge (cache AND login page) is out of the path entirely.
      if [ -n "${PANEL_ORIGIN_IP:-}" ] && [ "$attempt" -eq 3 ] && [ -n "$host" ]; then
        resolve=(--resolve "${host}:443:${PANEL_ORIGIN_IP}" --resolve "${host}:80:${PANEL_ORIGIN_IP}")
        _fr_log "retrying release download directly at origin ${PANEL_ORIGIN_IP} (CDN bypassed)"
      fi

      curl -fsSL --max-time 300 --connect-timeout 20 \
        "${resolve[@]}" \
        -H 'Cache-Control: no-cache, no-store, max-age=0' \
        -H 'Pragma: no-cache' \
        -H 'Accept: application/gzip, application/octet-stream' \
        -H 'User-Agent: reignovax-node-updater' \
        "${base}${path}?nocache=$(date +%s)-$$-${attempt}" -o "$dest"
      rc=$?

      if [ $rc -eq 0 ] && _fr_is_release "$dest"; then
        _fr_log "release payload verified ($(wc -c <"$dest") bytes) from ${base}"
        return 0
      fi

      if [ $rc -ne 0 ]; then
        _fr_log "release download failed (curl exit $rc) from ${base} — attempt ${attempt}/3"
      elif _fr_looks_like_cdn_page "$dest"; then
        _fr_log "the panel URL answered with a web page, not the release — a CDN/login screen is in front of ${base}"
      else
        _fr_log "release payload from ${base} is not a valid gzip archive (truncated or cached garbage)"
      fi
      sleep 3
    done
  done

  rm -f "$dest"
  _fr_log "could not download a valid release from: ${sources[*]}"
  _fr_log "if the panel sits behind a CDN or a login screen, set MASTER_DIRECT=https://<origin-host> or PANEL_ORIGIN_IP=<origin ip> in /etc/default/autoscript-node"
  return 1
}
