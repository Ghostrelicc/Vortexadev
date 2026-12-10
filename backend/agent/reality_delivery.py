"""Public camouflage delivery; never distribute node private keys."""
import json

KEY = "reality.keys.v1"
DEFAULT_DESTS = [
    {"port": 443, "dest": "dash.cloudflare.com:443", "serverNames": ["dash.cloudflare.com"]},
    {"port": 80, "dest": "dash.cloudflare.com:80", "serverNames": ["dash.cloudflare.com"]},
]


def reality_fragment(node_id, node_rev, secret, read, write, seal):
    raw = read(KEY, "")
    try:
        stored = json.loads(raw) if isinstance(raw, str) else raw
    except (ValueError, TypeError):
        return {}
    if not isinstance(stored, dict) or not stored.get("rev"):
        return {}
    clean = {k: v for k, v in stored.items() if k not in ("privateKey", "publicKey")}
    if "privateKey" in stored or stored.get("publicKey"):
        write(KEY, json.dumps({**clean, "publicKey": ""}))
    if not secret or str(node_rev or "") == str(clean["rev"]):
        return {}
    explicit = isinstance(clean.get("dests"), list)
    dests = clean.get("dests") if explicit else DEFAULT_DESTS
    d443 = next((d for d in dests if d.get("port") == 443 and not str(d.get("dest", "")).endswith(":80")), None)
    name = str(clean.get("serverName") or "").strip().lower()
    if d443:
        names = d443.get("serverNames") or []
        if names and ((name and name not in names) or (not name and explicit)):
            name = names[0]
    clean.update(serverName=name, dests=dests)
    envelope = seal(secret, "reality-settings", f"reality-settings:{node_id}", json.dumps(clean).encode())
    return {"realityKeys": {"rev": clean["rev"], "settingsSealed": envelope}}