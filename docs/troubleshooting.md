# Troubleshooting

## Panel URL doesn't load

```bash
reignovax status
systemctl status autoscript-agent nginx
nginx -t
```

Confirm DNS points at this VPS and that 80/443 are open in the OS firewall and your
cloud provider's security list.

## TLS certificate failed to issue

acme.sh uses HTTP-01, so port 80 must reach the VPS. On Cloudflare-proxied hostnames
temporarily disable **Always Use HTTPS**, then run `reignovax repair`.

## A node shows offline

On the node VPS: `systemctl status grvpn-agent` and confirm it can reach the panel
hostname on :443. Re-run the node installer from **Nodes → Add node** to re-register.

## VLESS TCP resets while WebSocket works

Check the client log for the Xray core version. If it shows **26.2.6**, update the core before retesting TCP REALITY. The same profiles that reset on 26.2.6 were verified on **26.11.9**. In v2rayN, look under **Help → Check Update** for the core updater. [v2rayN update menu](https://github.com/2dust/v2rayN/discussions/8530) · [Xray 26.11.9](https://github.com/XTLS/Xray-core/releases/tag/v26.11.9)

Refresh the subscription after updating the panel so TCP TLS profiles include the HTTP/1.1 ALPN setting. Keep the profile's assigned port and TLS server name.

## Update didn't change the version

```bash
reignovax version
```

If the installed release still lags, the release may not be published yet — the CLI
only installs tagged GitHub releases.

## `/etc/autoscript/agent.env: line NN: <word>: command not found`

An env value containing a space was written unquoted (e.g. `BRAND_NAME=ReignovaX VPN`).
Fixed in the installer — all values are single-quoted. On an existing install, quote the
offending line in `/etc/autoscript/agent.env` and run `reignovax restart`.

## Panel URL shows `ERR_CONNECTION_CLOSED` after a reinstall

The browser reaching the server and then having the socket closed with no
response means something answered on `:443` that is not a working nginx TLS
vhost. On a box that was installed, uninstalled and installed again, it is
almost always leftover state:

* a half-finished node vhost (`/etc/nginx/conf.d/grvpn-node.conf`) pointing at
  a certificate that was never issued — `nginx` refuses the config or serves
  the wrong one,
* a stale `xray` / `stunnel` process still holding `:443` while nginx is down,
* certificate files under `/etc/autoscript/certs` that are missing, empty or
  unreadable by the nginx worker (variable-based `ssl_certificate` fails at
  handshake time, so `nginx -t` still passes),
* Cloudflare set to **Flexible** SSL in front of an HTTPS origin.

### Fix it

```bash
reignovax doctor          # diagnose and auto-repair
reignovax health          # diagnose only
```

### Start completely fresh

```bash
cd /opt/autoscript
./uninstall.sh --yes            # removes panel + node + nginx vhosts + certs
bash backend/install.sh --fresh # or: ./install.sh --fresh
```

`--fresh` runs the same purge automatically, so a reinstall never inherits the
previous install's nginx, certificate, service or firewall state. Add
`--keep-acme` to reuse already-issued certificates and avoid Let's Encrypt
rate limits while testing.

## Installer stops while configuring fail2ban

If the installer reports `PANEL_TRUSTED_IPS: unbound variable`, update to this
release and run the install again. A clean installation has no trusted-IP
allowlist by default; the installer now treats that as an empty value instead
of stopping after the systemd units are installed.

For a full reset, run `./uninstall.sh --yes` first, then `./install.sh --fresh`.
The purge removes panel data too. To keep old accounts, create a backup with
`reignovax backup` before uninstalling; the fresh installer offers to restore the
newest `/root/autoscript-backup-*.tar.gz` archive into the newly generated
installation.
