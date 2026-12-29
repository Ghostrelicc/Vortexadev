# Xray connection profiles

Open **Infrastructure → Connection profiles** and select **Global profiles** or a specific node. The global view includes fleet defaults for the built-in profiles and templates for custom listeners. Use **Override on node** to change specific fields. Subsequent global edits update inherited fields, and **Restore global defaults** clears the override. **Copy missing profiles** creates additional copies and preserves settings on existing copies.

Assign a global custom profile in the account editor. ReignovaX delivers the profile and its private listener material only to nodes selected by accounts using that profile. Each node reports whether the profile applied.

| Where | Settings |
| --- | --- |
| Account | VLESS Vision flow for compatible TCP profiles. Built-in TCP REALITY selects Vision automatically. |
| Listener | Transport, security, port, generated path, sniffing and socket settings. Dedicated TLS listeners also have a minimum TLS version, unknown SNI rejection and optional node ECH. |
| Client links | SNI, fingerprint, ALPN, VMess cipher, WebSocket early data, gRPC multi-stream and public ECH config. The profile can be included or hidden in subscriptions. |
| Transport options | xHTTP upload buffering, header size and SSE response header. REALITY clock tolerance applies on the listener. |

For a named profile, open **Transport options → Advanced Xray JSON**. The editor shows the JSON fields available for the chosen TCP, WebSocket, HTTPUpgrade, gRPC or xHTTP transport. Use the `shared`, `inbound` and `outbound` objects to set the options for each end. For example, TCP accepts a structured HTTP header, gRPC has client stream timing options, and xHTTP has separate upload, download, HTTP/2 and multiplexing settings. The same editor can tune socket options and the TLS settings for dedicated listeners. Custom REALITY profiles support TCP, xHTTP and gRPC for VLESS, VMess and Trojan. TCP VLESS and Trojan profiles with TLS or REALITY can also set `inbound.fallbacks` using a target profile ID, with optional SNI, ALPN and path matchers. The target must be an enabled dedicated non-TLS profile on the same node. Generated listener paths, managed TLS keys and account assignments use their existing controls.

Use **Xray JSON** next to a named account profile to copy its outbound object into an Xray client configuration. Share links carry the options supported by their formats. Use the outbound JSON for options such as arbitrary request headers or gRPC keepalive timing. Newer core fields also require a compatible Xray core on the nodes and clients.

VLESS encryption needs a matching pair on the listener and in its links. Generate it on the profile’s node, choose an online node for a global profile, or enter an existing pair.

Dedicated TCP TLS and REALITY profiles support FinalMask in **Advanced Xray JSON**. Use a shared.finalmask TCP Sudoku mask when both ends need matching settings. Use outbound.finalmask for client-only fragmentation. Masks can also sit in common.shared / common.outbound, and TCP masks accept udp and quicParams (hop interval, brutal congestion rates); links automatically drop server-only masks, swap upload/download rates where the client needs them, and mirror legacy singular fragment length/delay values.

externalProxy in common.shared lets one listener advertise several fronting addresses. Each entry produces its own connection profile and share link (with optional forceTls override and VLESS routing value), dialling the configured destination and port; the node keeps the listener-side externalProxy object out of the Xray listener settings.

Additional inbound TLS options include echSockopt and echServerKeys; HTTP/2 and xHTTP profiles expose h2Params, and xHTTP upload methods accept POST, PUT, PATCH, DELETE, OPTIONS, GET and HEAD (with scMaxEachPostBytes up to 2147483647). Socket options now include addressPortStrategy, tcpFastOpen, happyEyeballs, and customSockopt entries with a system selector (bool, linux, windows, darwin) and extended network values (tcp, udp, tcp4, tcp6, udp4, udp6). TCP inbounds accept acceptProxyProtocol.

For a VLESS reverse connection, use the **Reverse proxy** control on a dedicated TCP, WebSocket or xHTTP profile with TLS or REALITY where the transport supports it. Set the destination and loopback port in the advanced JSON and assign exactly one VLESS account per serving node. Copy **Reverse client JSON** from the account, run it on the device that can reach the target service, and use the displayed loopback endpoint from the node.

The built-in connection profiles are the default on a fresh install. Advanced settings are optional. On a global custom profile, nested transport settings inherit individually. A node override keeps the transport fields edited for that node.

Open **Routing & outbounds → Advanced Xray rule sets** to block GeoSite or GeoIP destination categories. Use `geosite:category-ads-all`, `geoip:private` or `ext:custom.dat:category`. A node can inherit the fleet lists or save its own lists, including empty ones. **Refresh official rule files weekly** lets Xray update the installed GeoIP Lite and GeoSite files. It is off by default. Custom files must be installed in the Xray resource directory on each relevant node. The node validates the full candidate before replacing the active config, so an unavailable category or file leaves the running config in place.
Use **Upload a custom rule file** in the same panel to install a GeoIP or GeoSite file on the selected node or on the chosen fleet nodes. Enter a category from the file so each node can verify it before installation. Check each transfer result before using the category in a rule.

Use **Check routes** before saving a connection profile. The panel shows the ports and destinations resolved on each node. For a global port conflict, enter a replacement on the affected node or skip it. Custom shared WebSocket, HTTPUpgrade, and xHTTP profiles can use paths on managed Nginx ports. **Give port to Xray** requires explicit confirmation and works on ports exclusively managed by that node’s Nginx configuration. Shared web and SSH-over-WebSocket routes on that port stop serving during takeover. Removing or disabling the exclusive profile returns the listener to Nginx.

Account creation has three steps. Enter the credentials and limits, choose protocols and connection profiles, then choose the nodes and their routing. The per-node site exception applies to the panel site blocklist. GeoIP, GeoSite, and custom rule-file blocks still apply.

For node ECH, enter the public hostname in the editor and generate a pair on a compatible node. A dedicated TLS port is required. To use an existing node-local pair, enter its Base64 public config and place the matching Base64 private key at **/etc/autoscript/xray-ech/<profile-id>.key** with root ownership and mode **0600**. Shared HTTPS ports use the frontend’s TLS configuration.

Custom REALITY profiles can also generate an ML-DSA-65 pair. Use a compatible client and a REALITY target with a certificate chain suitable for ML-DSA. Xray 26.11.9 requires valid certificate verification. For a private certificate, enter its SHA-256 fingerprint as a TLS pin. Use comma-separated hex fingerprints to accommodate certificate rotation. Regenerating any pair changes the settings clients receive, so refresh those subscriptions after the serving nodes report the new profile as applied.

The node agent requires both a TLS server certificate and its enrolled panel client certificate for inbound RPC. Update the panel and node agents together before enabling managed key generation or switching custom TCP profiles to account-controlled Vision.
