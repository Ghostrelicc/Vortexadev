"""Node-local SSH banner writer.

The panel ships one banner bundle per heartbeat. The text still carries
``{{SERVER_COUNTRY}}`` / ``{{SERVER_FLAG}}`` / ``{{SERVER_NODE}}`` /
``{{SERVER_CITY}}`` / ``{{SERVER_SEQ}}`` / ``{{SERVER_LINE}}`` placeholders —
this module fills them with THIS node's identity (derived from the node id,
e.g. ``it-mil-01`` -> 🇮🇹 Italy · Milan · 01, and ``{{SERVER_LINE}}`` ->
``🇮🇹 Italy - Milan - 01``) so a user connecting to Milan sees Milan, not the
panel's own location.

Every field is written on its own line with CRLF endings: Android SSH clients
(HTTP Custom, HTTP Injector, DarkTunnel) otherwise reflow the pre-auth banner
into one long appended paragraph.
"""
from __future__ import annotations
import os
import re
import subprocess
import unicodedata
from pathlib import Path

GLOBAL_BANNER = Path("/etc/grvpn-ssh-banner.html")
USER_BANNER_DIR = Path("/etc/grvpn/banners")
SSHD_CONF = Path("/etc/ssh/sshd_config.d/90-grvpn-user-banners.conf")
SSHD_GLOBAL_CONF = Path("/etc/ssh/sshd_config.d/89-grvpn-banner.conf")

COUNTRY_NAMES = {
    "us": "United States", "uk": "United Kingdom", "gb": "United Kingdom",
    "de": "Germany", "nl": "Netherlands", "fr": "France", "it": "Italy",
    "es": "Spain", "pt": "Portugal", "pl": "Poland", "se": "Sweden",
    "fi": "Finland", "no": "Norway", "dk": "Denmark", "ch": "Switzerland",
    "at": "Austria", "be": "Belgium", "ie": "Ireland", "ro": "Romania",
    "tr": "Turkey", "ru": "Russia", "ua": "Ukraine", "in": "India",
    "sg": "Singapore", "jp": "Japan", "kr": "South Korea", "hk": "Hong Kong",
    "cn": "China", "tw": "Taiwan", "id": "Indonesia", "my": "Malaysia",
    "th": "Thailand", "vn": "Vietnam", "ph": "Philippines", "pk": "Pakistan",
    "bd": "Bangladesh", "ae": "UAE", "sa": "Saudi Arabia", "qa": "Qatar",
    "il": "Israel", "eg": "Egypt", "za": "South Africa", "ng": "Nigeria",
    "ke": "Kenya", "au": "Australia", "nz": "New Zealand", "ca": "Canada",
    "mx": "Mexico", "br": "Brazil", "ar": "Argentina", "cl": "Chile",
}

CITY_NAMES = {
    "mil": "Milan", "ams": "Amsterdam", "fra": "Frankfurt", "lon": "London",
    "par": "Paris", "nyc": "New York", "lax": "Los Angeles", "sgp": "Singapore",
    "tyo": "Tokyo", "hkg": "Hong Kong", "syd": "Sydney", "tor": "Toronto",
    "mum": "Mumbai", "del": "Delhi", "dxb": "Dubai", "ist": "Istanbul",
    "waw": "Warsaw", "sto": "Stockholm", "hel": "Helsinki", "mad": "Madrid",
    "sao": "Sao Paulo", "jhb": "Johannesburg", "seo": "Seoul", "kul": "Kuala Lumpur",
}


def _flag(cc: str) -> str:
    cc = (cc or "").strip().lower()
    if len(cc) != 2 or not cc.isalpha():
        return "🏳"
    return "".join(chr(0x1F1E6 + ord(ch) - ord("a")) for ch in cc)


def server_vars(node_id: str) -> dict[str, str]:
    # Explicit admin-set overrides always win over id-parsing. Guessing
    # geography from a naming convention is fragile the moment someone
    # names a node "prod-vpn-01"; the operator can set NODE_COUNTRY /
    # NODE_CITY / NODE_FLAG in /etc/default/autoscript-node to force the
    # correct value.
    env_country = (os.environ.get("NODE_COUNTRY") or "").strip()
    env_city = (os.environ.get("NODE_CITY") or "").strip()
    env_flag = (os.environ.get("NODE_FLAG") or "").strip()

    nid = (node_id or "").strip().lower()
    parts = [p for p in re.split(r"[-_.]", nid) if p]
    cc = parts[0][:2] if parts and len(parts[0]) >= 2 else ""
    city_key = parts[1][:3] if len(parts) > 1 else ""

    country = env_country or COUNTRY_NAMES.get(cc, cc.upper() if len(cc) == 2 else "")
    # Fall back to the raw segment when it isn't in CITY_NAMES; when there IS
    # no city-shaped segment at all, leave city empty and let apply() drop the
    # dangling label line rather than rendering "City:" with nothing after it.
    if env_city:
        city = env_city
    elif city_key:
        city = CITY_NAMES.get(city_key, city_key.upper())
    else:
        city = ""

    flag = env_flag or (_flag(cc) if country else "")

    # Surface misconfigured node names in the log the moment they cause a
    # blank field. A node id that DID split into 2+ segments but still failed
    # to resolve is almost certainly a naming-convention mistake, not intent.
    if len(parts) >= 2 and (not country or not city):
        try:
            import logging
            logging.getLogger("grvpn.banner").warning(
                "banner geo-fallback: node_id=%r cc=%r city_key=%r country=%r city=%r "
                "(set NODE_COUNTRY / NODE_CITY / NODE_FLAG to override)",
                node_id, cc, city_key, country, city,
            )
        except Exception:
            pass

    # Sequence number of this node inside its city (the trailing "01" of
    # "it-mil-01"). Kept as text so leading zeros survive.
    seq = ""
    for p in reversed(parts):
        if p.isdigit():
            seq = p
            break
    seq = (os.environ.get("NODE_SEQ") or "").strip() or seq
    # "🇮🇹 Italy - Milan - 01" — the single line clients show as "Server:".
    line = " - ".join(x for x in [f"{flag} {country}".strip(), city, seq] if x)

    return {
        "{{SERVER_COUNTRY}}": country,
        "{{SERVER_FLAG}}": flag,
        "{{SERVER_NODE}}": node_id or "",
        "{{SERVER_CITY}}": city,
        "{{SERVER_SEQ}}": seq,
        "{{SERVER_LINE}}": line,
    }


# --------------------------------------------------------------------------
# Hard-wrap padding
#
# Android SSH clients (HTTP Custom, HTTP Injector, DarkTunnel) render the
# pre-auth banner as FLOWED text: they ignore our CRLF and simply append the
# next line to the current one until the view is full. That is the "everything
# stuck on one line" bug. The reliable fix is to pad every line with spaces
# out to the client's render width, so the padding itself consumes the rest of
# the row and the next field is pushed onto a fresh line.
#
# Width is configurable per node with NODE_BANNER_COLS (0 disables padding).

DEFAULT_COLS = 46


def _cols() -> int:
    raw = (os.environ.get("NODE_BANNER_COLS") or "").strip()
    if raw.isdigit():
        return max(0, min(200, int(raw)))
    return DEFAULT_COLS


def _cw(ch: str) -> int:
    """Rendered width of one character in the client's monospace view."""
    o = ord(ch)
    if unicodedata.combining(ch) or o in (0xFE0F, 0xFE0E, 0x200D):
        return 0
    if unicodedata.east_asian_width(ch) in ("W", "F"):
        return 2
    if 0x1F300 <= o <= 0x1FAFF or 0x2600 <= o <= 0x27BF:
        return 2
    return 1


def _width(s: str) -> int:
    return sum(_cw(ch) for ch in s)


def pad_line(line: str, cols: int) -> str:
    """Pad `line` with trailing spaces so it fills whole rows of `cols`.

    A line longer than one row is padded out to the NEXT multiple of `cols`,
    so wrapped content still ends flush and the following field starts clean.
    """
    if cols <= 0 or not line:
        return line
    w = _width(line)
    target = cols if w <= cols else ((w + cols - 1) // cols) * cols
    return line + " " * (target - w)


def pad_block(lines: list[str], cols: int) -> list[str]:
    # HTML lines are consumed by clients that render markup; padding those adds
    # nothing and can disturb the layout, so only plain-text rows are padded.
    return [ln if ("<" in ln and ">" in ln) else pad_line(ln, cols) for ln in lines]


# Immutable project attribution. Enforced here as well as on the panel so a
# node that receives a tampered bundle still shows it. The restored copy uses
# the same framed seal as the shipped templates, so a stripped watermark never
# comes back as a bare one-liner.
BRAND_NAME = "ReignovaX VPN"
BANNER_ATTRIBUTION = f"Powered by {BRAND_NAME}"

WATERMARK_HTML = (
    '<span style="color:#1E293B;font-size:13px;">◆ ─────────────────────────── ◆</span><br>'
    '<span style="color:#0EA5E9;font-size:11px;letter-spacing:5px;">P O W E R E D&nbsp;&nbsp;B Y</span><br>'
    f'<span style="color:#7C3AED;font-size:16px;letter-spacing:2px;"><b>◈ {BRAND_NAME} ◈</b></span><br>'
    f'<span style="color:#475569;font-size:10px;letter-spacing:1px;">{BANNER_ATTRIBUTION}'
    ' · Premium Multi-Node Network</span><br>'
    '<span style="color:#1E293B;font-size:13px;">◆ ─────────────────────────── ◆</span>'
)

WATERMARK_TEXT = (
    "╔════════════════════════════╗\n"
    "   ⚡ P O W E R E D   B Y ⚡\n"
    f"   ◈ {BANNER_ATTRIBUTION} ◈\n"
    "     Premium Multi-Node Network\n"
    "╚════════════════════════════╝"
)


def _render(text: str, vars_: dict[str, str]) -> str:
    out = ((text or "").replace("GRVPN Vortexa", BRAND_NAME)
           .replace("G R V P N&nbsp;&nbsp;V O R T E X A", BRAND_NAME))
    if BANNER_ATTRIBUTION not in out:
        seal = WATERMARK_HTML if ("<" in out and ">" in out) else WATERMARK_TEXT
        out = out.rstrip() + "\n" + seal
    for ph, val in vars_.items():
        out = out.replace(ph, val)
        out = out.replace("{" + ph[2:-2] + "}", val)
    # One field per line, CRLF, no duplicate blanks — clients that join lines
    # produce the "everything appended together" bug otherwise.
    raw = [ln.rstrip() for ln in out.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    lines: list[str] = []
    # Drop lines that are just a "Label:" with nothing after it — this happens
    # when a SERVER_* / per-user placeholder resolved to an empty string; the
    # dangling label is visually broken ("City:" with no city), so omit it
    # rather than render it. A line with any non-label content is kept as-is.
    dangling = re.compile(r"^\s*[A-Za-z][A-Za-z _-]*:\s*$")
    for ln in raw:
        if dangling.match(ln):
            continue
        if not ln and (not lines or not lines[-1]):
            continue
        lines.append(ln)
    while lines and not lines[-1]:
        lines.pop()
    # Pad AFTER substitution: the placeholders above change every line length,
    # so the panel can't compute this for us.
    cols = _cols()
    lines = pad_block(lines, cols)
    # An empty line must still occupy a full row, otherwise the client just
    # skips it and the visual spacing between blocks disappears.
    lines = [ln if ln else (" " * cols if cols > 0 else "") for ln in lines]
    return "\r\n".join(lines) + "\r\n"



def _write_if_changed(path: Path, content: str, mode: int = 0o644) -> bool:
    try:
        if path.is_file() and path.read_text(encoding="utf-8", errors="replace") == content:
            return False
    except Exception:
        pass
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    try:
        os.chmod(path, mode)
    except Exception:
        pass
    return True


SERVER_MESSAGE = Path("/etc/grvpn-ssh-message.txt")


def _remove(path: Path) -> bool:
    """Delete a managed file; True when something was actually removed."""
    try:
        if path.exists():
            path.unlink()
            return True
    except Exception:
        pass
    return False


def _apply_message(bundle: dict, vars_: dict[str, str]) -> None:
    """Post-login server message, printed by the grvpn-motd login shell.

    Separate from the pre-auth banner on purpose: the admin can turn the
    banner off entirely and still greet users after they authenticate (or
    the other way round). An empty/disabled message removes the file, which
    the login shell treats as "print nothing".
    """
    enabled = bundle.get("messageEnabled")
    text = bundle.get("message")
    if enabled is False or not isinstance(text, str) or not text.strip():
        _remove(SERVER_MESSAGE)
        return
    _write_if_changed(SERVER_MESSAGE, _render(text, vars_))


def _reload_sshd() -> None:
    try:
        subprocess.run(
            ["bash", "-lc",
             "sshd -t && (systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null) || true"],
            check=False, timeout=10,
        )
    except Exception:
        pass


def apply(bundle: dict, node_id: str) -> None:
    """Write the global + per-user banners for this node. Reloads sshd only
    when the sshd config itself changed (banner file rewrites are free)."""
    if not isinstance(bundle, dict):
        return
    vars_ = server_vars(node_id)
    _apply_message(bundle, vars_)

    # Banner switched off in the panel: drop every managed banner file and the
    # sshd drop-ins that point at them, then reload sshd so the pre-auth text
    # disappears on the next connection instead of on the next reinstall.
    if bundle.get("enabled") is False:
        changed = _remove(GLOBAL_BANNER) | _remove(SSHD_GLOBAL_CONF) | _remove(SSHD_CONF)
        try:
            for f in USER_BANNER_DIR.glob("*.html"):
                f.unlink(missing_ok=True)
        except Exception:
            pass
        if changed:
            _reload_sshd()
        return

    glob = bundle.get("global") or ""
    if glob:
        _write_if_changed(GLOBAL_BANNER, _render(glob, vars_))
        _write_if_changed(
            SSHD_GLOBAL_CONF,
            "# Auto-generated by autoscript-node. Do not edit.\n"
            f"Banner {GLOBAL_BANNER}\nPrintMotd no\n",
        )

    users = bundle.get("users") if isinstance(bundle.get("users"), dict) else {}
    USER_BANNER_DIR.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(USER_BANNER_DIR, 0o755)
    except Exception:
        pass
    entries: list[str] = []
    valid = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
    keep: set[str] = set()
    for name, text in users.items():
        if not valid.match(str(name or "")):
            continue
        path = USER_BANNER_DIR / f"{name}.html"
        _write_if_changed(path, _render(str(text), vars_))
        keep.add(path.name)
        entries.append(f"Match User {name}\n    Banner {path}")
    # Drop banners for accounts that no longer exist.
    try:
        for f in USER_BANNER_DIR.glob("*.html"):
            if f.name not in keep:
                f.unlink(missing_ok=True)
    except Exception:
        pass

    conf = ("# Auto-generated by autoscript-node. Do not edit by hand.\n"
            "# Per-user pre-auth SSH banner (dynamic node flag / usage / expiry).\n"
            + "\n".join(entries) + ("\n" if entries else ""))
    if _write_if_changed(SSHD_CONF, conf):
        _reload_sshd()
