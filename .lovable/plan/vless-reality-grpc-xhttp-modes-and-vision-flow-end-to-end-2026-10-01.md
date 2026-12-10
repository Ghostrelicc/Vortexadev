# VLESS Reality, gRPC, xHTTP modes and Vision flow, end to end

Delivery logic for account push and node sync stays untouched. Accounts that already exist keep working, and their stored transport values do not change.

## Current state (from the repo today)
- The node has no Reality key generation, and no code reports Reality keys. The bug in section 2.1 is still open.
- Account create and `PATCH /accounts/{id}` still check transports against `{ws, httpupgrade, xhttp, grpc}`, so they drop `tcp` and `reality-*` (section 2.3).
- The TypeScript code already knows about `reality-tcp` and `reality-xhttp`, but it treats them as wire types, so the links it builds are broken (section 2.4).
- There are no Reality or gRPC tests under `node/tests/`.
- The node version is currently 2.24.0.

## Phase 1: remote node and links (sections 2, 4, 5, 7, 8)
1. **Node keys (2.1)**: new `node/agent/services/reality.py`. It parses both `xray x25519` output formats and writes `/etc/default/autoscript-node-reality` once, with mode 0600. Values set by hand in `/etc/default/autoscript-node` win. `xray_config.py` reads keys from there.
2. **Heartbeat (2.2)**: each beat carries `reality: {tcp, xhttp}` with public values only. The panel stores it per node, and it survives restarts.
3. **Backend (2.3, 2.5, 2.6)**: create and PATCH accept `tcp`, `reality-tcp` and `reality-xhttp` for VLESS only. Other protocols drop `reality-*`. `_vmess_link_tcp` accepts and ignores `flow`. VLESS TCP+TLS links carry the account flow. `_xray_uri` emits Reality only when the node has reported its keys.
4. **TypeScript links (2.4, 7)**: Reality links go on the wire as `type=tcp` or `type=xhttp` with `security=reality` plus `pbk`, `sid`, `sni` and `fp`. Reality xHTTP is always `mode=stream-one`. Labels are unique and say TLS or REALITY. Port summaries count Reality as `:443`. Python and TypeScript share one fixture so both build identical links.
5. **Vision rules (4)**: the server always uses plain `xtls-rprx-vision`. The existing `-udp443` collapse in node-sync is kept.
6. **Version**: bump to **2.25.0** (minor). This means `node/VERSION`, `__init__.py`, and `version.py` (FALLBACK_VERSION plus a changelog entry).

## Phase 2: account picker (sections 2.7, 2.8, 3)
- A pure function, `src/lib/vless-transport-picker.ts`, maps the UI toggles to `{transports, xhttpMode, flow}` and back. The create dialog and the edit dialog both use it.
- **TCP card**: TLS and REALITY sub-toggles. **xHTTP card**: independent multi-select modes. **Stream One card**: TLS and REALITY sub-toggles. The rule about dropping a stray `xhttp` follows the spec.
- The flow picker appears only when `tcp` or `reality-tcp` is selected. Otherwise `flow: ""` is sent.
- The edit dialog keeps the full comma-separated `xhttpMode`.

## Phase 3: tests with real binaries
- The sandbox downloads the official Xray release (26.x) and nginx.
- **Node**: x25519 parsing for both formats. Env file is 0600 and is never overwritten. `build()` with all five transports passes `xray run -test`.
- **Backend**: allow-list rules, Reality only with reported keys, and flow placement.
- **Web**: every picker case in section 8, plus the create-then-edit round trip.
- **End to end**: local server and client Xray processes, with curl through a SOCKS inbound, covering:
  - TLS-TCP Vision
  - Reality-TCP
  - Reality-xHTTP stream-one
  - gRPC, both direct and through nginx `grpc_pass` with h2c to 10041–10043 using `grvpn-grpc.conf`
  - UDP/443 for each row of the flow table, if the sandbox allows UDP egress. If it doesn't, the report will say so.

## Phase 4: Xray in front of :443 on the panel box (section 6), opt-in
- The marker file `/etc/autoscript/local-xray-front` turns it on. `listens()` in `apply_settings.sh` honours it:
  - With the marker, nginx listens on loopback plain h1 and h2c with `proxy_protocol` and `real_ip_header proxy_protocol`.
  - `$scheme` is forced to `https` for the 443 server blocks.
  - Every port other than 443 stays exactly as it is.
- `setup_xray.sh` adds the public `reality-tcp` → `reality-xhttp` → `front-tls` chain, using the panel cert and ALPN fallbacks to nginx with PROXY protocol v2. `xray_client.py` gains users for those three inbounds.
- `backend/scripts/local-front.sh enable|disable|status`:
  - It backs up the configs, then runs `nginx -t`, `xray run -test` and an HTTPS health check.
  - If any check fails, it restores the backup on its own.
  - Certificate renewal reloads Xray through a deploy hook.
- `local-01` reports its Reality public keys the same way remote nodes do.
- Acceptance runs in a throwaway setup inside the sandbox:
  - The panel works over HTTP/1.1 and HTTP/2.
  - Vision, Reality-TCP and Reality-xHTTP all connect.
  - A probe with the wrong SNI gets the panel site.
  - WS, HTTPUpgrade, xHTTP and gRPC still work.
  - The real client IP shows up in logs.
  - `disable` restores the configs byte for byte.
- **Stop rule**: if any of those checks can't be made safe, Phase 4 does not ship, and the report names exactly what blocked it.

## Report
- What changed and why.
- Each test with its real output.
- Anything that wasn't verified.
- The new version number.
- Complete files, each with its path and where to paste it.

## Technical notes
- Phases 1 to 3 can ship without Phase 4.
- Phase 4 touches the live panel's `:443`, so it ships last and only after all of its checks pass.
- This is a large change. I'll report after each phase so you can deploy step by step.
