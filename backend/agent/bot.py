"""
Autoscript Telegram bot — premium edition.

Complete separation of Admin and User panels:
  * `/start` auto-routes to the correct home based on admin status.
  * Every screen edits the same message in place with clear breadcrumbs and
    consistent Home / Back / Refresh controls.
  * All destructive actions require an explicit confirmation step.
  * Support requests are routed to admins with a Reply button that DMs the
    reply straight back to the originating user.

Backend contract: everything goes through the agent HTTP API on 127.0.0.1;
the bot never touches the database or the filesystem directly.
"""
from __future__ import annotations

import asyncio
import html
import logging
import os
import re
import time
import uuid as _uuid
from datetime import datetime

from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qsl, urlencode, urlparse

import httpx
from telegram import (
    InlineKeyboardButton, InlineKeyboardMarkup, Update, InputFile,
    ReplyKeyboardRemove, BotCommand, BotCommandScopeDefault, BotCommandScopeChat,
    MenuButtonCommands, WebAppInfo,
)
from telegram.constants import ParseMode
from telegram.error import BadRequest, TelegramError
from telegram.ext import (
    Application, ApplicationHandlerStop, CommandHandler, ContextTypes,
    MessageHandler, CallbackQueryHandler, ChatMemberHandler, TypeHandler, filters,
)

logging.basicConfig(level=logging.INFO, format="bot %(levelname)s %(message)s")
log = logging.getLogger("bot")
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)

INTERNAL_TOKEN = os.environ.get("BOT_INTERNAL_TOKEN", "")
BRAND_NAME = "ReignovaX VPN"

PROTOCOLS = [("ssh", "SSH"), ("vmess", "VMess"), ("vless", "VLESS"), ("trojan", "Trojan"), ("zivpn", "ZIVPN UDP")]
ADMIN_PROTOCOLS = [*PROTOCOLS, ("wireguard", "WireGuard"), ("amneziawg", "AmneziaWG"), ("mtproto", "Telegram proxy")]
PROTO_LABEL = dict(ADMIN_PROTOCOLS)

# In-memory support ticket routing: admin_chat_id -> user_chat_id
# Populated whenever an admin taps "Reply" on a support message.
_REPLY_ROUTES: Dict[int, int] = {}

# Last admin who DM'd a given user — enables one-tap "Reply to admin".
# user_chat_id -> admin_chat_id
_LAST_ADMIN_DM: Dict[int, int] = {}


def _extract_media(m) -> tuple[str, str]:
    """Return (mediaType, fileId) for a Telegram message, or ('', '')."""
    if not m:
        return "", ""
    if m.photo:
        return "photo", m.photo[-1].file_id
    if m.document:
        return "document", m.document.file_id
    if m.video:
        return "video", m.video.file_id
    if m.animation:
        return "animation", m.animation.file_id
    if m.voice:
        return "voice", m.voice.file_id
    if m.audio:
        return "audio", m.audio.file_id
    if m.sticker:
        return "sticker", m.sticker.file_id
    return "", ""


async def _persist_admin_reply(target: int, m, *, source: str, bot_tag: str) -> None:
    """Persist an admin reply (text + optional media) so the web support
    panel mirrors what was sent via Telegram."""
    body = (m.text or "").strip() if m else ""
    caption = (m.caption or "").strip() if m else ""
    media_type, file_id = _extract_media(m)
    payload = {
        "telegramId": str(target),
        "sender": "admin",
        "text": body,
        "caption": caption,
        "mediaType": media_type,
        "fileId": file_id,
        "bot": bot_tag,
        "source": source,
    }
    try:
        await agent("POST", "/support/append", json=payload)
    except Exception as e:
        log.debug("support persist (admin) failed: %s", e)

# Cache admin status briefly to keep menus snappy without hammering the API.
_ADMIN_CACHE: Dict[str, Tuple[float, bool]] = {}
_ADMIN_TTL = 30.0


# ────────────────────────── HTTP helper ────────────────────────────────────
# ── Single source of truth ────────────────────────────────────────────────
# The bot no longer reads the account store directly. Every call goes to the
# PANEL (`PANEL_URL`), which performs the upstream hop itself and rewrites all
# usage/presence fields with the fleet-measured values from its heartbeat
# ledger before answering. Two readers of two different stores is exactly how
# the bot and the panel came to disagree about how many bytes an account had
# spent — there is now exactly one place those numbers come from.
PANEL_URL = (os.environ.get("PANEL_URL") or "").strip() or (
    f"http://127.0.0.1:{os.environ.get('WEB_INTERNAL_PORT', '3000')}"
)
# Everything the bot asks for is mounted under this prefix on the panel.
PANEL_BOT_PREFIX = "/api/public/bot/api"


def _agent_verify_tls() -> bool:
    override = (os.environ.get("AGENT_VERIFY_TLS") or "").strip().lower()
    if override in {"1", "true", "yes", "on"}:  return True
    if override in {"0", "false", "no", "off"}: return False
    parsed = urlparse(PANEL_URL)
    return not (parsed.scheme == "https" and parsed.hostname in {"127.0.0.1", "localhost", "::1"})


class PanelError(RuntimeError):
    def __init__(self, message: str, status: int = 0):
        super().__init__(message)
        self.status = status


_panel_client: httpx.AsyncClient | None = None


def panel_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        timeout=httpx.Timeout(25, connect=4),
        limits=httpx.Limits(max_connections=12, max_keepalive_connections=6),
        verify=_agent_verify_tls(),
    )


async def agent(method: str, path: str, **kwargs) -> Any:
    if not path.startswith("/") or path.startswith("//"):
        raise ValueError("Invalid panel route")
    url = f"{PANEL_URL.rstrip('/')}{PANEL_BOT_PREFIX}{path}"
    headers = {"X-Internal-Token": INTERNAL_TOKEN}
    try:
        if _panel_client is None:
            async with panel_client() as client:
                response = await client.request(method, url, headers=headers, **kwargs)
        else:
            response = await _panel_client.request(method, url, headers=headers, **kwargs)
    except httpx.RequestError as error:
        raise PanelError("The panel is temporarily unavailable. Try again shortly.") from error
    try:
        payload = response.json() if response.content else {}
    except ValueError as error:
        raise PanelError("The panel returned an invalid response.", response.status_code) from error
    if response.is_error:
        body = as_dict(payload)
        status = response.status_code
        detail = body.get("detail") or body.get("error")
        if status >= 500:
            detail = "The panel is temporarily unavailable. Try again shortly."
        elif status in (401, 403):
            if not isinstance(detail, str) or not detail:
                detail = "This action is unavailable. Contact support if it persists."
        elif not isinstance(detail, str) or not detail:
            detail = "The panel could not complete this action."
        raise PanelError(detail[:320], status)
    return payload


def _clean_err(e: BaseException) -> str:
    if isinstance(e, PanelError):
        return str(e)
    return "This action could not be completed. Try again or contact support."


def as_dict(value: Any) -> Dict[str, Any]:
    """Backend endpoints sometimes return [] while initializing; never let
    Telegram handlers crash by calling .get() on non-dicts."""
    return value if isinstance(value, dict) else {}


def as_list(value: Any) -> List[Any]:
    return value if isinstance(value, list) else []


# ────────────────────────── Formatting helpers ─────────────────────────────
def h(s: Any) -> str:
    return html.escape(str(s or ""))


def fmt_bytes(n: Any) -> str:
    n = float(n or 0)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if n < 1024: return f"{n:.2f} {unit}"
        n /= 1024
    return f"{n:.2f} PB"


def fmt_bps(n: Any) -> str:
    n = float(n or 0)
    for unit in ("bps", "Kbps", "Mbps", "Gbps"):
        if n < 1000: return f"{n:.1f} {unit}"
        n /= 1000
    return f"{n:.1f} Tbps"


def days_left(iso: str) -> int:
    try:
        from datetime import datetime, timezone
        exp = datetime.fromisoformat(iso.replace("Z", "+00:00"))
        return max(0, (exp - datetime.now(timezone.utc)).days)
    except Exception:
        return 0


def time_left(iso: str) -> str:
    """Human-friendly remaining time: '2d 3h 15m', '3h 40m', '25m', or 'Expired'."""
    try:
        from datetime import datetime, timezone
        exp = datetime.fromisoformat(iso.replace("Z", "+00:00"))
        secs = int((exp - datetime.now(timezone.utc)).total_seconds())
        if secs <= 0:
            return "Expired"
        d, r = divmod(secs, 86400)
        hh, r = divmod(r, 3600)
        m, _ = divmod(r, 60)
        if d:
            return f"{d}d {hh}h {m}m"
        if hh:
            return f"{hh}h {m}m"
        return f"{max(1, m)}m"
    except Exception:
        return "—"


def bar(pct: float, width: int = 10) -> str:
    """Text progress bar: ▰▰▰▰▱▱▱▱▱▱ 40%."""
    try:
        pct = max(0.0, min(100.0, float(pct)))
    except Exception:
        pct = 0.0
    filled = int(round(pct / 100 * width))
    return "▰" * filled + "▱" * (width - filled)


def expiry_pill(iso: str) -> str:
    """Traffic-light emoji for expiry proximity."""
    if not iso:
        return "⚫"
    try:
        from datetime import datetime, timezone
        exp = datetime.fromisoformat(iso.replace("Z", "+00:00"))
        secs = (exp - datetime.now(timezone.utc)).total_seconds()
        if secs <= 0:      return "⚫"
        if secs < 86400:   return "🔴"
        if secs < 3*86400: return "🟡"
        return "🟢"
    except Exception:
        return "⚫"


def rel_time(iso: str) -> str:
    """Human "2h ago" / "3d ago" / "Jul 12"."""
    if not iso:
        return "—"
    try:
        from datetime import datetime, timezone
        t = datetime.fromisoformat(iso.replace("Z", "+00:00"))
        secs = (datetime.now(timezone.utc) - t).total_seconds()
        if secs < 60:    return "just now"
        if secs < 3600:  return f"{int(secs//60)}m ago"
        if secs < 86400: return f"{int(secs//3600)}h ago"
        if secs < 7*86400: return f"{int(secs//86400)}d ago"
        return t.strftime("%b %d, %Y")
    except Exception:
        return "—"


def status_pill(status: str, online: bool = False) -> str:
    s = (status or "").lower()
    if online:            return "🟢 Online"
    if s == "active":     return "🔵 Active"
    if s == "suspended":  return "🟠 Suspended"
    if s == "locked":     return "🔒 Locked"
    if s in ("expired", "disabled"): return "⚫ Expired"
    return f"⚪ {s.title() or 'Unknown'}"


# ────────────────────────── Premium UI primitives ──────────────────────────
_HR   = "━━━━━━━━━━━━━━━━━━━━"        # heavy divider (hero headers)
_HR_S = "┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈"           # soft divider (section split)

def hero(title: str, subtitle: str = "") -> str:
    """Premium page header with a heavy underline."""
    out = [f"<b>{title}</b>"]
    if subtitle:
        out.append(f"<i>{subtitle}</i>")
    return "\n".join(out) + "\n"

def section(title: str) -> str:
    return f"\n<b>{title}</b>"

def kv(label: str, value: str, icon: str = "") -> str:
    prefix = f"{icon} " if icon else ""
    return f"{prefix}<b>{label}</b>  ·  {value}"

def stat_chip(icon: str, label: str, value: str) -> str:
    return f"{icon} <b>{value}</b> <i>{label}</i>"

def avatar_glyph(name: str) -> str:
    """Emoji ring around the first letter for a premium profile block."""
    letter = (name or "?").strip()[:1].upper() or "?"
    return f"⟪ <b>{letter}</b> ⟫"



# ────────────────────────── Screen renderer ────────────────────────────────
async def screen(update: Update, text: str, kb: Optional[InlineKeyboardMarkup] = None):
    """Edit the current message in place; fall back to a fresh message if we
    can't (e.g. because the original had a photo or is too old)."""
    q = update.callback_query
    if q and q.message:
        try:
            await q.edit_message_text(
                text, parse_mode=ParseMode.HTML, reply_markup=kb,
                disable_web_page_preview=True,
            )
            return
        except BadRequest as e:
            if "not modified" in str(e).lower():
                return
    target = (q.message if q else update.effective_message)
    if target is None:
        return
    await target.reply_text(
        text, parse_mode=ParseMode.HTML, reply_markup=kb,
        disable_web_page_preview=True,
    )


def kb(*rows: List[InlineKeyboardButton]) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([[b for b in r if b] for r in rows if r])


def nav_row(*, home_cb: str = "home", back_cb: Optional[str] = None,
            refresh_cb: Optional[str] = None) -> List[InlineKeyboardButton]:
    row: List[InlineKeyboardButton] = []
    if refresh_cb:
        row.append(InlineKeyboardButton("🔄 Refresh", callback_data=refresh_cb))
    if back_cb:
        row.append(InlineKeyboardButton("« Back", callback_data=back_cb))
    row.append(InlineKeyboardButton("🏠 Home", callback_data=home_cb))
    return row


# ────────────────────────── Context / auth ─────────────────────────────────
async def get_user_ctx(update: Update, ref: str = "") -> dict:
    u = update.effective_user
    return as_dict(await agent("POST", "/bot/user/start", json={
        "telegramId": str(u.id),
        "telegramName": f"@{u.username}" if u.username else (u.full_name or ""),
        "refCode": ref,
    }))


async def is_admin(update: Update, ttl: float = _ADMIN_TTL) -> bool:
    if update.effective_user is None:
        return False
    tg = str(update.effective_user.id)
    hit = _ADMIN_CACHE.get(tg)
    now = time.monotonic()
    if hit and (now - hit[0] < ttl):
        return hit[1]
    try:
        r = as_dict(await agent("POST", "/bot/admin/verify", json={"telegramId": tg}))
        val = bool(r.get("isAdmin"))
    except Exception:
        val = False
    if len(_ADMIN_CACHE) >= 2048 and tg not in _ADMIN_CACHE:
        _ADMIN_CACHE.pop(next(iter(_ADMIN_CACHE)))
    _ADMIN_CACHE[tg] = (now, val)
    return val


# ============================================================================
#                              USER PANEL
# ============================================================================
def _default_welcome(name: str = "") -> str:
    who = (name or "").strip() or "there"
    return hero(f"👋 Welcome to {h(BRAND_NAME)}", f"Hi, {h(who[:80])}!")

DEFAULT_WELCOME = _default_welcome()


# ── Panel edition (Basic / Advanced) ────────────────────────────────────────
# Same bot, same code, two editions. In BASIC the reseller/payment surface is
# unavailable to normal users (buying, wallet, top-up, referrals, gift/coupon
# redemption, currency switching). Admins always keep the full bot: stats,
# logs, race logs, backups, account information, everything.
# Nothing is deleted — the panel keeps every wallet/payment/transaction row and
# switching back to Advanced restores the menu exactly as it was.
_ADV_ONLY_DEFAULT = {
    "buy", "wallet", "topup", "referrals", "giftCodes", "coupons", "currencySwitch",
    "trial", "support",
}
_EDITION: Dict[str, Any] = {
    "value": (os.environ.get("PANEL_EDITION", "advanced") or "advanced").strip().lower(),
    "advancedOnly": set(_ADV_ONLY_DEFAULT),
    "ts": 0.0,
}
if _EDITION["value"] not in ("basic", "advanced"):
    _EDITION["value"] = "advanced"


def _apply_edition(settings: dict) -> None:
    """Absorb edition info from a /bot settings payload."""
    ed = str((settings or {}).get("edition") or "").strip().lower()
    if ed in ("basic", "advanced"):
        _EDITION["value"] = ed
        _EDITION["ts"] = time.time()
    adv = (settings or {}).get("advancedOnlyFeatures")
    if isinstance(adv, list) and adv:
        _EDITION["advancedOnly"] = {str(x) for x in adv}


async def refresh_edition(ttl: float = 60.0) -> str:
    """Cached edition lookup (defaults to advanced when the panel is silent)."""
    if time.time() - float(_EDITION["ts"] or 0) < ttl:
        return str(_EDITION["value"])
    try:
        _apply_edition(as_dict(await agent("GET", "/bot")))
    except Exception:
        _EDITION["ts"] = time.time()
    return str(_EDITION["value"])


def edition_basic() -> bool:
    return str(_EDITION["value"]) == "basic"


def advanced_only(name: str) -> bool:
    return name in _EDITION["advancedOnly"]


def feat(u: dict, name: str) -> bool:
    """True when a bot feature is enabled. Missing config = enabled, so a
    panel that never saved feature switches keeps the full menu."""
    # Basic edition hides advanced/reseller-only features from normal users.
    # The stored switch is left untouched, so Advanced brings it straight back.
    if edition_basic() and advanced_only(name) and not u.get("isAdmin"):
        return False
    f = u.get("features") or {}
    if not isinstance(f, dict):
        return True
    v = f.get(name)
    return True if v is None else bool(v)


def _on(f: dict, name: str) -> bool:
    v = (f or {}).get(name)
    return True if v is None else bool(v)



async def _bot_features() -> dict:
    """Feature switches straight from the panel (used outside user context)."""
    try:
        s = as_dict(await agent("GET", "/bot"))
        _apply_edition(s)
        f = s.get("features") or {}
        return f if isinstance(f, dict) else {}
    except Exception:
        return {}




_USER_SECTIONS = {
    "manage": ("Account tools", (
        ("Dashboard", "u:dash", "dashboard"),
        ("Profile", "u:prof", "profile"),
        ("Activity", "u:act", "activity"),
        ("Usage history", "u:usage:24h", "usageLogs"),
    )),
    "billing": ("Wallet & billing", (
        ("Plans", "u:buy", "buy"),
        ("Wallet", "u:wal", "wallet"),
        ("Top up", "u:wtop", "topup"),
        ("Redeem gift", "u:gift", "giftCodes"),
        ("Redeem coupon", "u:coup", "coupons"),
        ("Referrals", "u:ref", "referrals"),
    )),
}


def _section_buttons(u: dict, section_id: str) -> list[InlineKeyboardButton]:
    _, entries = _USER_SECTIONS[section_id]
    buttons = [
        InlineKeyboardButton(label, callback_data=callback)
        for label, callback, feature in entries
        if feat(u, feature) and (feature != "referrals" or u.get("referralEnabled"))
    ]
    if section_id == "billing":
        if u.get("canTrial") and feat(u, "trial"):
            buttons.append(InlineKeyboardButton("Start free trial", callback_data="u:trial"))
        if feat(u, "currencySwitch"):
            current = str(u.get("currency") or "USD").upper()
            target = "PKR" if current == "USD" else "USD"
            buttons.append(InlineKeyboardButton(f"Switch to {target}", callback_data=f"u:cur:{target}"))
    return buttons


def user_home_kb(u: dict) -> InlineKeyboardMarkup:
    actions = (
        ("🛒 Buy a plan", "u:buy", "buy"),
        ("📱 My subscriptions", "u:me", "myAccounts"),
        ("💳 Wallet", "u:wal", "wallet"),
        ("💬 Get support", "u:sup", "support"),
        ("🤝 Invite & earn", "u:ref", "referrals"),
        ("🎁 Redeem gift", "u:gift", "giftCodes"),
        ("🏷 Use coupon", "u:coup", "coupons"),
        ("📊 My usage", "u:usage:24h", "usageLogs"),
    )
    available = [InlineKeyboardButton(label, callback_data=callback)
                 for label, callback, feature in actions
                 if feat(u, feature) and (feature != "referrals" or u.get("referralEnabled"))]
    if u.get("canTrial") and feat(u, "trial"):
        available.append(InlineKeyboardButton("✨ Try for free", callback_data="u:trial"))
    if feat(u, "currencySwitch"):
        target = "PKR" if str(u.get("currency") or "USD").upper() == "USD" else "USD"
        available.append(InlineKeyboardButton(f"💱 Switch to {target}", callback_data=f"u:cur:{target}"))
    if feat(u, "topup") and not feat(u, "wallet"):
        available.append(InlineKeyboardButton("➕ Top up balance", callback_data="u:wtop"))
    if feat(u, "profile"):
        available.append(InlineKeyboardButton("👤 My profile", callback_data="u:prof"))
    rows = [available[i:i + 2] for i in range(0, len(available), 2)]
    more = []
    if u.get("isAdmin") and feat(u, "adminPanel"):
        more.append(InlineKeyboardButton("Admin console", callback_data="a:home"))
    if more:
        rows.append(more)
    links = []
    for key, label in (("forceChannel", "Announcements"), ("forceGroup", "Community")):
        handle = str(u.get(key) or "").strip().lstrip("@")
        if re.fullmatch(r"[A-Za-z0-9_]{3,32}", handle):
            links.append(InlineKeyboardButton(label, url=f"https://t.me/{handle}"))
    return kb(*rows, links)


async def user_section(update: Update, context: ContextTypes.DEFAULT_TYPE, section_id: str):
    u = await get_user_ctx(update)
    context.user_data.pop("awaiting", None)
    if not feat(u, "botReplies") and not u.get("isAdmin"):
        return await user_home(update, context)
    title, _ = _USER_SECTIONS[section_id]
    buttons = _section_buttons(u, section_id)
    description = "" if buttons else "There are no available actions in this section."
    if section_id == "billing" and buttons:
        description = f"{int(u.get('points') or 0):,} points · {h(u.get('currency') or 'USD')}"
    rows = [buttons[i:i + 2] for i in range(0, len(buttons), 2)]
    await screen(update, hero(title, description), kb(*rows, nav_row(home_cb="u:home")))


async def user_home(update: Update, context: ContextTypes.DEFAULT_TYPE, ref: str = ""):
    settings: dict = {}
    try:    settings = as_dict(await agent("GET", "/bot"))
    except Exception as e: log.warning("settings: %s", e)
    _apply_edition(settings)

    try:    u = await get_user_ctx(update, ref)
    except Exception as e:
        return await screen(update, f"⚠️ Backend unavailable: <code>{h(_clean_err(e))}</code>")
    # Master kill switch: no panel for users. Support still works — when no
    # dedicated support bot is configured the MAIN bot acts as the support bot.
    if not feat(u, "botReplies") and not u.get("isAdmin"):
        rows: List[List[InlineKeyboardButton]] = []
        if feat(u, "support"):
            rows.append([InlineKeyboardButton("💬 Support Chat", callback_data="u:sup")])
        note = ("🤖 The bot menu is currently switched off."
                + ("\n\nYou can still reach a human through support below."
                   if rows else "\n\nPlease try again later."))
        return await screen(update, note, InlineKeyboardMarkup(rows) if rows else None)


    accts: List[dict] = []
    try:
        accts = [a for a in as_list(await agent(
            "GET", f"/bot/accounts/{update.effective_user.id}")) if isinstance(a, dict)]
    except Exception:
        pass
    active = [a for a in accts if a.get("status") in {"active", "trial"}]
    expiry = min((a["expiresAt"] for a in active if a.get("expiresAt")), default="")
    tg_user = update.effective_user
    name = (tg_user.full_name or tg_user.username or "").strip() or "there"
    welcome = _default_welcome(name)
    tpl = (settings.get("welcomeText") or "").strip()
    if tpl:
        admin_msg = (tpl.replace("{name}", h(name))
                       .replace("{username}", h(f"@{tg_user.username}" if tg_user.username else name))
                       .replace("{brand}", h(BRAND_NAME)))
        welcome = f"{welcome}\n\n{admin_msg}"
    media = (settings.get("welcomeMedia") or "").strip()
    if media and update.message and not update.callback_query:
        try:
            low = media.lower()
            if low.endswith((".mp4", ".gif")):
                await update.message.reply_animation(media)
            else:
                await update.message.reply_photo(media)
        except Exception as e:
            log.warning("welcome media: %s", e)
    body = welcome
    if feat(u, "buy"):
        body += "\n\n🛒 Choose <b>Buy a plan</b> to get started."
    if feat(u, "myAccounts"):
        body += "\n📱 Open <b>My subscriptions</b> to connect a device."
    if feat(u, "usageLogs"):
        body += "\n📊 Tap <b>My usage</b> to see your data and charts."
    if active:
        body += f"\n\n<b>{len(active)} active subscription{'s' if len(active) != 1 else ''}</b>"
        if expiry:
            body += f"\nNext expiry {h(time_left(expiry))}"
    elif accts:
        body += "\n\nOpen My subscriptions to review or renew your plans."
    rstat = (u.get("referralStatus") or "").lower()
    if rstat == "attributed":
        body += "\n\n🤝 <i>Invited by a friend — open <b>Invite &amp; earn</b> to see your bonus and invite others.</i>"
    elif rstat == "already":
        body += "\n\n⚠️ <i>You’ve already been referred by someone — a user can only be referred once.</i>"
    elif rstat == "notnew":
        body += "\n\n⚠️ <i>Referral links only work for brand-new users. You’ve already started the bot, so you can’t be referred anymore.</i>"
    elif rstat == "self":
        body += "\n\n⚠️ <i>You can’t refer yourself. Share your link with friends instead.</i>"
    elif rstat == "invalid":
        body += "\n\n⚠️ <i>That referral link is invalid or expired.</i>"
    elif rstat == "limit":
        body += "\n\n⚠️ <i>That referrer has reached their maximum invites — you weren’t attributed.</i>"
    await screen(update, body, user_home_kb(u))



# ---- Dashboard --------------------------------------------------------------
async def user_dashboard(update: Update, context: ContextTypes.DEFAULT_TYPE):
    tg = str(update.effective_user.id)
    try:
        accts = [a for a in as_list(await agent("GET", f"/bot/accounts/{tg}")) if isinstance(a, dict)]
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="u:home")))
    u = await get_user_ctx(update)
    total = len(accts)
    active = sum(1 for a in accts if a.get("status") == "active")
    online = sum(1 for a in accts if a.get("online"))
    used = sum(int(a.get("usedBytes") or 0) for a in accts)
    quota_total = sum(int(a.get("quotaBytes") or 0) for a in accts)
    quota_pct = (used / quota_total * 100.0) if quota_total > 0 else 0.0
    lines = [
        hero("📊 My Dashboard", "Overview of your VPN accounts"),
        f"📦 <b>{total}</b> accounts   ·   🔵 <b>{active}</b> active   ·   🟢 <b>{online}</b> online",
        f"⭐ <b>{u.get('points',0)}</b> pts   ·   💱 <b>{h((u.get('currency') or 'USD'))}</b>",
    ]
    lines.append(section("📶 Traffic"))
    if quota_total:
        lines.append(f"Used  <b>{fmt_bytes(used)}</b>  /  {fmt_bytes(quota_total)}")
        lines.append(f"{bar(quota_pct)}  <b>{quota_pct:.0f}%</b>")
    else:
        lines.append(f"Used  <b>{fmt_bytes(used)}</b>  <i>· unlimited</i>")
    if accts:
        lines.append(section("📦 Pinned accounts"))
        for a in accts[:5]:
            pill = expiry_pill(a.get("expiresAt", ""))
            proto = PROTO_LABEL.get(a["protocol"], a["protocol"].upper())
            quota_s = f" / {fmt_bytes(a.get('quotaBytes'))}" if a.get("quotaBytes") else ""
            lines.append(
                f"{pill}  <code>{h(a['username'])}</code>  ·  {h(proto)}\n"
                f"      {fmt_bytes(a.get('usedBytes'))}{quota_s}  ·  ⏳ {h(time_left(a.get('expiresAt','')))}"
            )
    else:
        lines.append("\n<i>No VPN accounts yet — tap</i> <b>Buy</b> <i>or</i> <b>Free Trial</b><i>.</i>")
    controls = kb(
        [InlineKeyboardButton("📱 My subscriptions", callback_data="u:me"),
         InlineKeyboardButton("🛒 Buy", callback_data="u:buy")],
        [InlineKeyboardButton("👤 Profile", callback_data="u:prof"),
         InlineKeyboardButton("🕓 Activity", callback_data="u:act")],
        nav_row(home_cb="u:home", refresh_cb="u:dash"),
    )
    await screen(update, "\n".join(lines), controls)





# ---- User usage logs (own accounts, aggregated) -----------------------------
PAGE = 5


async def user_usage(update: Update, context: ContextTypes.DEFAULT_TYPE, selection: str = ""):
    if not update.effective_chat or update.effective_chat.type != "private":
        return await screen(update, "📊 Open a private chat with the bot to view your usage.")
    tg = str(update.effective_user.id)
    try:
        accounts = [a for a in as_list(await agent("GET", f"/bot/accounts/{tg}"))
                    if isinstance(a, dict) and str(a.get("webviewUrl") or "").startswith("https://")]
    except Exception as exc:
        return await screen(update, hero("📊 My usage", h(_clean_err(exc))), kb(nav_row(home_cb="u:home")))
    pages = max(1, (len(accounts) + PAGE - 1) // PAGE)
    page = min(int(selection), pages - 1) if re.fullmatch(r"\d{1,5}", selection) else 0
    rows = [[InlineKeyboardButton(f"📊 {a.get('subscriptionName') or a['username']}",
                                  web_app=WebAppInfo(url=a["webviewUrl"]))]
            for a in accounts[page * PAGE:(page + 1) * PAGE]]
    pager = []
    if page:
        pager.append(InlineKeyboardButton("‹ Previous", callback_data=f"u:usage:{page-1}"))
    if page + 1 < pages:
        pager.append(InlineKeyboardButton("Next ›", callback_data=f"u:usage:{page+1}"))
    tip = "Choose a subscription to see downloads, uploads, and data history." if rows else "No usage links are available yet."
    await screen(update, hero("📊 My usage", tip), kb(*rows, pager, nav_row(home_cb="u:home")))


async def user_accounts(update: Update, context: ContextTypes.DEFAULT_TYPE, page: int = 0):
    tg = str(update.effective_user.id)
    accts = [a for a in as_list(await agent("GET", f"/bot/accounts/{tg}")) if isinstance(a, dict)]
    if not accts:
        await refresh_edition()
        if edition_basic() and not await is_admin(update):
            # Basic edition: users cannot buy anything from the bot, so tell
            # them plainly that no account is linked to their Telegram yet.
            return await screen(update,
                hero("📱 My subscriptions", "No account assigned")
                + "\n<i>You currently have no account linked to this Telegram."
                  " Please contact your administrator.</i>",
                kb(nav_row(home_cb="u:home")))
        return await screen(update,
            hero("📱 My subscriptions", "No VPN accounts yet")
            + "\n<i>Tap</i> <b>Buy</b> <i>or</i> <b>Free Trial</b> <i>to create your first one.</i>",
            kb([InlineKeyboardButton("🛒 Buy", callback_data="u:buy"),
                InlineKeyboardButton("🎁 Trial", callback_data="u:trial")],
               nav_row(home_cb="u:home")))

    pages = max(1, (len(accts) + PAGE - 1) // PAGE)
    page = max(0, min(page, pages - 1))
    slice_ = accts[page*PAGE:(page+1)*PAGE]
    rows: List[List[InlineKeyboardButton]] = []
    for a in slice_:
        if not a.get("id"):
            continue
        if a.get("paymentOrderId"):
            label = a.get("subscriptionName") or a.get("username") or "Subscription"
        else:
            dot = "🟢" if a.get("online") else expiry_pill(a.get("expiresAt", ""))
            protos = a.get("protocols") or [a.get("protocol", "")]
            proto = " / ".join(PROTO_LABEL.get(p, p.upper()) for p in protos if p)
            left = time_left(a.get("expiresAt", ""))
            label = f"{dot} {a.get('username','')} · {proto} · ⏳ {left} · 📶 {fmt_bytes(a.get('usedBytes'))}"
        rows.append([InlineKeyboardButton(label, callback_data=f"u:acc:{a['id']}")])


    if pages > 1:
        rows.append([
            InlineKeyboardButton("‹ Prev", callback_data=f"u:mep:{page-1}") if page > 0 else InlineKeyboardButton(" ", callback_data="u:noop"),
            InlineKeyboardButton(f"Page {page+1}/{pages}", callback_data="u:noop"),
            InlineKeyboardButton("Next ›", callback_data=f"u:mep:{page+1}") if page < pages-1 else InlineKeyboardButton(" ", callback_data="u:noop"),
        ])
    rows.append(nav_row(home_cb="u:home", refresh_cb=f"u:mep:{page}"))
    header = hero("📱 My subscriptions", "Tap a subscription to connect your device or view usage.")
    await screen(update, header, InlineKeyboardMarkup(rows))



async def _user_owns(update: Update, aid: str) -> bool:
    """Cheap ownership check: aid must be among caller's accounts.
    Admins bypass this check so they can inspect any account from the
    user-panel view without hitting Not authorized."""
    if await is_admin(update):
        return True
    tg = str(update.effective_user.id)
    try:
        accts = [a for a in as_list(await agent("GET", f"/bot/accounts/{tg}"))
                 if isinstance(a, dict)]
    except Exception:
        return False
    return any((a.get("id") == aid) for a in accts)



def _acc_action_kb(aid: str, *, is_ssh: bool, proto: str,
                   sub_url: str, has_configs: bool,
                   allow_chooser: bool = False,
                   webview_url: str = "", private_chat: bool = True) -> InlineKeyboardMarkup:
    rows: List[List[InlineKeyboardButton]] = []
    info_row: List[InlineKeyboardButton] = []
    if sub_url:
        parts = urlparse(sub_url)
        query = [(key, value) for key, value in parse_qsl(parts.query, keep_blank_values=True) if key != "type"]
        target = parts._replace(query=urlencode([*query, ("type", "html")])).geturl()
        info_row.append(InlineKeyboardButton("🌐 Open subscription", url=target))
    if webview_url and private_chat and webview_url.startswith("https://"):
        info_row.append(InlineKeyboardButton("📊 View usage", web_app=WebAppInfo(url=webview_url)))
    if info_row:
        rows.append(info_row)
    if sub_url or has_configs:
        rows.append([InlineKeyboardButton("Show QR", callback_data=f"u:qr:{aid}"),
                     InlineKeyboardButton("Download setup", callback_data=f"u:dl:{aid}")])
    rows.append([InlineKeyboardButton("🗓 Renew plan", callback_data="u:buy")])
    rows.append([InlineKeyboardButton("🗑 Delete account", callback_data=f"u:delc:{aid}")])
    rows.append(nav_row(home_cb="u:home", back_cb="u:me", refresh_cb=f"u:acc:{aid}"))
    return InlineKeyboardMarkup(rows)


def _customer_connection_detail(detail: dict) -> dict:
    account = as_dict(detail.get("account"))
    if account.get("protocol") in ("vless", "vmess", "trojan") and not account.get("showRaw"):
        return {**detail, "connectionProfiles": [], "configLink": "", "configText": "", "cdns": []}
    return detail


async def user_account_detail(update: Update, context: ContextTypes.DEFAULT_TYPE, aid: str):
    """Premium VPN account detail — hero card, live stats, connection strings,
    plus action row (QR, Copy, Download, History, Renew, Reset, Delete)."""
    if not await _user_owns(update, aid):
        return await screen(update, "This account is unavailable.", kb(nav_row(home_cb="u:home", back_cb="u:me")))
    try:
        detail = _customer_connection_detail(as_dict(await agent("GET", f"/accounts/{aid}/detail")))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="u:home", back_cb="u:me")))
    a       = detail.get("account") or {}
    proto   = (a.get("protocol") or "").lower()
    is_ssh  = proto == "ssh"
    proto_l = PROTO_LABEL.get(proto, proto.upper())
    uname   = a.get("username") or ""
    status  = (a.get("status") or "").lower()
    online  = len(detail.get("activeIps") or []) or int(a.get("online") or 0)
    used_b  = int(a.get("usedBytes") or 0)
    quota   = int(a.get("quotaGb") or 0)
    quota_b = quota * (1024 ** 3)
    pct     = (used_b / quota_b * 100) if quota_b else 0.0
    used    = fmt_bytes(used_b)
    quota_l = "Unlimited" if not quota else f"{quota} GB"
    ip_lim  = "Unlimited" if not a.get("ipLimit") else str(a.get("ipLimit"))
    expires = a.get("expiresAt") or ""
    sub_url = detail.get("subscriptionUrl") or ""
    host    = detail.get("host") or a.get("host") or ""
    profiles = [p for p in as_list(detail.get("connectionProfiles")) if isinstance(p, dict)]

    if not update.effective_chat or update.effective_chat.type != "private":
        return await screen(update, "🔒 Open a private chat with the bot to view your subscription details.")
    label = detail.get("subscriptionName") or uname
    purchase_state = detail.get("purchaseState")
    if purchase_state and a.get("paymentOrderId"):
        restrictions = {"hold": "Your access is on hold.", "suspend": "Your access is suspended.",
                        "cancel": "This subscription was cancelled."}
        return await screen(update, hero(f"🔒 {h(label)}", restrictions.get(purchase_state, "Access restricted."))
                            + "\n\n📩 Tap Appeal decision to ask an admin to review your subscription.",
                            kb([InlineKeyboardButton("📩 Appeal decision", callback_data=f"u:pa:{a['paymentOrderId']}")],
                               nav_row(home_cb="u:home", back_cb="u:me")))

    hero_sub = f"{proto_l}  ·  {expiry_pill(expires)} {h(time_left(expires))}"
    body = [
        hero(f"📦 {h(label)}", hero_sub),
        section("📊 Overview"),
        kv("Status",   status_pill(status, online > 0), icon="•"),
        kv("Expires",  h(time_left(expires)),           icon="⏳"),
        kv("Data",     f"{used} / {quota_l}",           icon="📶"),
    ]
    if quota_b:
        body.append(f"   {bar(pct)}  <i>{pct:.1f}%</i>")
    body.append(kv("Devices", f"{online} online · limit {ip_lim}", icon="📱"))
    if host:
        body.append(kv("Server", f"<code>{h(host)}</code>",  icon="🌐"))
    if sub_url:
        body.append("🌐 Tap <b>Open in browser</b> below for your subscription link and setup.")

    # SSH login block
    if is_ssh:
        tls = ", ".join(map(str, detail.get("tlsPorts") or [])) or "443"
        pln = ", ".join(map(str, detail.get("plainPorts") or [])) or "80"
        body += [
            section("🔐 SSH login"),
            f"<b>Host</b>     <code>{h(host)}</code>",
            f"<b>User</b>     <code>{h(uname)}</code>",
        ]
        if a.get("password"):
            body.append(f"<b>Password</b> <code>{h(a['password'])}</code>")
        body += [
            f"<b>TLS ports</b>   <code>{h(tls)}</code>",
            f"<b>Plain ports</b> <code>{h(pln)}</code>",
        ]

    # Xray / other transports
    if profiles and not is_ssh:
        ports = sorted({p.get("port") for p in profiles if p.get("port")})
        trs = sorted({TRANSPORT_LABEL.get(p["network"], str(p["network"]).upper())
                      for p in profiles if p.get("network")})
        body.append(section(f"📡 Connection profiles · {len(profiles)}"))
        if trs:
            body.append(f"🧬 <b>Transports</b>  <code>{h(', '.join(trs))}</code>")
        if ports:
            body.append(f"🔌 <b>Ports</b>       <code>{h(', '.join(map(str, ports)))}</code>")
        # Show first 2 inline; rest are available from the web dashboard.
        preview = profiles[:2]
        for p in preview:
            line = f"\n• <b>{h(p.get('label'))}</b> · <code>{h(p.get('host'))}:{p.get('port')}</code>"
            link = f"<pre>{h(p.get('link',''))}</pre>"
            if sum(len(item) for item in body) + len(line) + len(link) < 3150:
                body.extend((line, link))
        if len(profiles) > len(preview):
            body.append(f"\n<i>…{len(profiles) - len(preview)} more — open the web dashboard</i>")


    # CDN endpoints
    cdns = [c for c in as_list(detail.get("cdns")) if isinstance(c, dict)]
    if cdns:
        body.append(section(f"☁️ CDN endpoints · {len(cdns)}"))
        for c in cdns:
            body.append(f"• <b>{h(c.get('name'))}</b>\n  <code>{h(c.get('url'))}</code>")

    controls = _acc_action_kb(aid, is_ssh=is_ssh, proto=proto,
                              sub_url=sub_url, has_configs=bool(profiles or is_ssh),
                              allow_chooser=bool(detail.get("allowConfigChooser")),
                              webview_url=detail.get("webviewUrl") or "",
                              private_chat=bool(update.effective_chat and update.effective_chat.type == "private"))
    text = ""
    for line in body:
        if len(text) + len(line) >= 3800:
            break
        text += f"\n{line}" if text else line
    await screen(update, text, controls)


# ─── VPN account: action handlers ────────────────────────────────────────────

async def _account_configs_text(detail: dict) -> str:
    """Everything a user needs to import — SSH login + every connection link."""
    a = detail.get("account") or {}
    lines: List[str] = [f"# {a.get('username','')} — {(a.get('protocol') or '').upper()}"]
    sub = detail.get("subscriptionUrl") or ""
    if sub:
        lines += ["", "# Subscription URL (paste in v2rayNG / Streisand / Hiddify):", sub]
    if (a.get("protocol") or "").lower() == "ssh":
        host = detail.get("host") or ""
        tls  = ", ".join(map(str, detail.get("tlsPorts") or [])) or "443"
        pln  = ", ".join(map(str, detail.get("plainPorts") or [])) or "80"
        lines += ["", "# SSH login",
                  f"Host:  {host}",
                  f"User:  {a.get('username','')}",
                  f"Pass:  {a.get('password','')}",
                  f"TLS ports:   {tls}",
                  f"Plain ports: {pln}"]
    for p in as_list(detail.get("connectionProfiles")):
        if not isinstance(p, dict):
            continue
        lines += ["", f"# {p.get('label','')}", p.get("link", "")]
    for c in as_list(detail.get("cdns")):
        if isinstance(c, dict):
            lines += ["", f"# CDN {c.get('name','')}", c.get("url", "")]
    return "\n".join(lines).strip()


async def user_account_qr(update: Update, context: ContextTypes.DEFAULT_TYPE, aid: str):
    """Send a QR code photo for the subscription URL (or first config link)."""
    if not await _user_owns(update, aid):
        return await screen(update, "Not authorized.", kb(nav_row(home_cb="u:home")))
    try:
        detail = _customer_connection_detail(as_dict(await agent("GET", f"/accounts/{aid}/detail")))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="u:home", back_cb=f"u:acc:{aid}")))
    a       = detail.get("account") or {}
    payload = detail.get("subscriptionUrl") or ""
    label   = "Subscription URL"
    if not payload:
        profs = [p for p in as_list(detail.get("connectionProfiles")) if isinstance(p, dict)]
        if profs:
            payload = profs[0].get("link") or ""
            label   = profs[0].get("label") or "Config"
    if not payload:
        return await screen(update, "No config available to encode.",
                            kb(nav_row(home_cb="u:home", back_cb=f"u:acc:{aid}")))
    try:
        import io as _io, qrcode as _qr
        img = _qr.make(payload)
        buf = _io.BytesIO(); img.save(buf, format="PNG"); buf.seek(0)
    except Exception as e:
        return await screen(update, f"❌ QR generation failed: {h(_clean_err(e))}",
                            kb(nav_row(home_cb="u:home", back_cb=f"u:acc:{aid}")))
    chat_id = update.effective_chat.id if update.effective_chat else None
    if not chat_id:
        return
    await context.bot.send_photo(
        chat_id, photo=InputFile(buf, filename=f"{a.get('username','vpn')}.png"),
        caption=f"📱 <b>{h(label)}</b>\n<code>{h(payload)}</code>",
        parse_mode=ParseMode.HTML,
        reply_markup=kb([InlineKeyboardButton("« Back to account",
                                              callback_data=f"u:acc:{aid}")]))


async def user_account_copy(update: Update, context: ContextTypes.DEFAULT_TYPE, aid: str):
    """Send every config link/summary as fresh copyable messages."""
    if not await _user_owns(update, aid):
        return await screen(update, "Not authorized.", kb(nav_row(home_cb="u:home")))
    try:
        detail = _customer_connection_detail(as_dict(await agent("GET", f"/accounts/{aid}/detail")))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="u:home", back_cb=f"u:acc:{aid}")))
    chat_id = update.effective_chat.id if update.effective_chat else None
    if not chat_id:
        return
    a = detail.get("account") or {}
    sub = detail.get("subscriptionUrl") or ""
    if sub:
        await context.bot.send_message(
            chat_id, f"🔗 <b>Subscription URL</b>\n<code>{h(sub)}</code>",
            parse_mode=ParseMode.HTML, disable_web_page_preview=True)
    profs = [p for p in as_list(detail.get("connectionProfiles")) if isinstance(p, dict)]
    for p in profs:
        await context.bot.send_message(
            chat_id,
            f"• <b>{h(p.get('label'))}</b> · <code>{h(p.get('host'))}:{p.get('port')}</code>\n"
            f"<pre>{h(p.get('link',''))}</pre>",
            parse_mode=ParseMode.HTML, disable_web_page_preview=True)
    if (a.get("protocol") or "").lower() == "ssh":
        host = detail.get("host") or ""
        await context.bot.send_message(
            chat_id,
            f"🔐 <b>SSH login</b>\n"
            f"Host: <code>{h(host)}</code>\n"
            f"User: <code>{h(a.get('username',''))}</code>\n"
            f"Pass: <code>{h(a.get('password',''))}</code>",
            parse_mode=ParseMode.HTML)
    await context.bot.send_message(
        chat_id, "Tap and hold any code block to copy it.",
        parse_mode=ParseMode.HTML,
        reply_markup=kb([InlineKeyboardButton("« Back to account",
                                              callback_data=f"u:acc:{aid}")]))


async def user_account_download(update: Update, context: ContextTypes.DEFAULT_TYPE, aid: str):
    """Send all configs as a downloadable .txt file."""
    if not await _user_owns(update, aid):
        return await screen(update, "Not authorized.", kb(nav_row(home_cb="u:home")))
    try:
        detail = _customer_connection_detail(as_dict(await agent("GET", f"/accounts/{aid}/detail")))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="u:home", back_cb=f"u:acc:{aid}")))
    text  = await _account_configs_text(detail)
    a     = detail.get("account") or {}
    fname = f"{a.get('username','vpn')}-{(a.get('protocol') or 'cfg')}.txt"
    import io as _io
    buf = _io.BytesIO(text.encode("utf-8")); buf.seek(0)
    chat_id = update.effective_chat.id if update.effective_chat else None
    if not chat_id:
        return
    await context.bot.send_document(
        chat_id, document=InputFile(buf, filename=fname),
        caption=f"⬇️ <b>{h(a.get('username',''))}</b> — full config bundle",
        parse_mode=ParseMode.HTML,
        reply_markup=kb([InlineKeyboardButton("« Back to account",
                                              callback_data=f"u:acc:{aid}")]))


async def user_account_history(update: Update, context: ContextTypes.DEFAULT_TYPE, aid: str):
    """Show live connected devices + recent subscription/config fetches."""
    if not await _user_owns(update, aid):
        return await screen(update, "Not authorized.", kb(nav_row(home_cb="u:home")))
    try:
        detail = as_dict(await agent("GET", f"/accounts/{aid}/detail"))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="u:home", back_cb=f"u:acc:{aid}")))
    hits: List[dict] = []
    try:
        hits = [x for x in as_list(
            await agent("GET", f"/accounts/{aid}/subscription/hits?limit=15"))
                if isinstance(x, dict)]
    except Exception:
        pass
    a       = detail.get("account") or {}
    ips     = [x for x in as_list(detail.get("activeIps")) if isinstance(x, dict)]
    lines: List[str] = [hero(f"🕘 Connection history", h(a.get("username", "")))]

    lines.append(section(f"🟢 Live devices · {len(ips)}"))
    if not ips:
        lines.append("<i>No live connections right now.</i>")
    for ip in ips[:10]:
        parts = [f"<code>{h(ip.get('ip'))}</code>"]
        if ip.get("country"): parts.append(h(ip["country"]))
        if ip.get("device"):  parts.append(h(ip["device"]))
        lines.append("• " + " · ".join(parts))
        if ip.get("host"):
            lines.append(f"   <i>{h(ip['host'])}</i>")
        if ip.get("lastSeen"):
            lines.append(f"   <i>last seen {h(rel_time(ip['lastSeen']))}</i>")

    lines.append(section(f"📥 Recent config fetches · {len(hits)}"))
    if not hits:
        lines.append("<i>No fetches recorded yet.</i>")
    for r in hits[:12]:
        ua = (r.get("client") or r.get("userAgent") or "").strip() or "—"
        ipc = " · ".join([x for x in (r.get("ip"), r.get("country")) if x]) or "—"
        lines.append(f"• <b>{h(ua[:32])}</b>\n   {h(ipc)} · <i>{h(rel_time(r.get('ts','')))}</i>")

    await screen(update, "\n".join(lines)[:3900],
                 kb(nav_row(home_cb="u:home", back_cb=f"u:acc:{aid}",
                            refresh_cb=f"u:hi:{aid}")))


async def user_account_reset(update: Update, context: ContextTypes.DEFAULT_TYPE,
                             aid: str, confirmed: bool = False):
    if not await _user_owns(update, aid):
        return await screen(update, "Not authorized.", kb(nav_row(home_cb="u:home")))
    if not confirmed:
        return await screen(
            update,
            hero("♻️ Reset traffic", "This zeroes your counted usage on this account.")
            + "\n<i>Devices will need to reconnect. Continue?</i>",
            kb([InlineKeyboardButton("✅ Yes, reset",  callback_data=f"u:rst!:{aid}"),
                InlineKeyboardButton("« Cancel",       callback_data=f"u:acc:{aid}")]))
    try:
        await agent("POST", f"/bot/admin/accounts/{aid}/reset-traffic")
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="u:home", back_cb=f"u:acc:{aid}")))
    return await user_account_detail(update, context, aid)


async def user_account_delete(update: Update, context: ContextTypes.DEFAULT_TYPE,
                              aid: str, confirmed: bool = False):
    if not await _user_owns(update, aid):
        return await screen(update, "Not authorized.", kb(nav_row(home_cb="u:home")))
    if not confirmed:
        return await screen(
            update,
            hero("🗑 Delete account", "This permanently removes the account and all its configs.")
            + "\n<i>You can't undo this. Continue?</i>",
            kb([InlineKeyboardButton("✅ Yes, delete", callback_data=f"u:del!:{aid}"),
                InlineKeyboardButton("« Cancel",       callback_data=f"u:acc:{aid}")]))
    try:
        await agent("DELETE", f"/bot/admin/accounts/{aid}")
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="u:home", back_cb=f"u:acc:{aid}")))
    return await user_accounts(update, context, 0)



TRANSPORT_LABEL = {
    "ws": "WebSocket", "httpupgrade": "HTTPUpgrade", "xhttp": "xHTTP", "grpc": "gRPC",
    "tcp": "TCP TLS", "reality-tcp": "TCP REALITY", "reality-xhttp": "xHTTP REALITY",
}
XHTTP_MODES = [("auto", "Auto"), ("stream-up", "Stream-Up"),
               ("stream-one", "Stream-One"), ("packet-up", "Packet-Up")]


async def user_config_pick(update: Update, context: ContextTypes.DEFAULT_TYPE, aid: str):
    """Multi-select transport / XHTTP-mode picker honoring plan.maxProtocols."""
    if not await _user_owns(update, aid):
        return await screen(update, "This account is unavailable.", kb(nav_row(home_cb="u:home", back_cb="u:me")))
    try:
        detail = as_dict(await agent("GET", f"/accounts/{aid}/detail"))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="u:home", back_cb=f"u:acc:{aid}")))
    a = detail.get("account") or {}
    allowed_t: list[str] = []
    allowed_m: list[str] = []
    max_protocols = 0
    try:
        plans = [p for p in as_list(await agent("GET", "/plans")) if isinstance(p, dict)]
        plan = next((p for p in plans if p.get("id") == a.get("planId")), None)
        if plan:
            allowed_t = [t for t in (plan.get("allowedTransports") or []) if t]
            allowed_m = [m for m in (plan.get("allowedXhttpModes") or []) if m]
            max_protocols = int(plan.get("maxProtocols") or 0)
    except Exception:
        pass
    if not allowed_t:
        allowed_t = ["ws", "httpupgrade", "xhttp", "grpc"]
    if not allowed_m:
        allowed_m = [m for m, _ in XHTTP_MODES]
    cur_t = [t.lower() for t in (a.get("transports") or [])]
    cur_m = [m.strip().lower() for m in (a.get("xhttpMode") or "auto").split(",") if m.strip()]
    if not cur_m:
        cur_m = ["auto"]
    picked_count = len([t for t in cur_t if t in allowed_t]) if cur_t else len(allowed_t)
    rows: List[List[InlineKeyboardButton]] = []
    if max_protocols > 0:
        rows.append([InlineKeyboardButton(
            f"🧬 Pick up to {max_protocols} transport{'s' if max_protocols != 1 else ''} — selected {picked_count}/{max_protocols}",
            callback_data="u:noop")])
    else:
        rows.append([InlineKeyboardButton("🧬 Toggle transports to keep:", callback_data="u:noop")])
    for t in allowed_t:
        # Empty cur_t = "all allowed" — treat as everything on.
        active = (not cur_t) or (t in cur_t)
        mark = "✅ " if active else "▫️ "
        rows.append([InlineKeyboardButton(f"{mark}{TRANSPORT_LABEL.get(t, t.upper())}",
                                          callback_data=f"u:sct:{aid}:{t}")])
    if ("xhttp" in allowed_t) and (not cur_t or "xhttp" in cur_t):
        rows.append([InlineKeyboardButton("── XHTTP mode ──", callback_data="u:noop")])
        for code, label in XHTTP_MODES:
            if code not in allowed_m:
                continue
            mark = "✅ " if code in cur_m else "▫️ "
            rows.append([InlineKeyboardButton(f"{mark}{label}",
                                              callback_data=f"u:scm:{aid}:{code}")])
    rows.append([InlineKeyboardButton("🌈 Show all allowed", callback_data=f"u:sct:{aid}:all")])
    rows.append(nav_row(home_cb="u:home", back_cb=f"u:acc:{aid}"))
    header = "🧬 <b>Choose your config</b>\n"
    if max_protocols > 0:
        header += f"Your plan lets you pick up to <b>{max_protocols}</b> transport{'s' if max_protocols != 1 else ''}.\n"
    else:
        header += "Toggle which transports you want to use. Extra ones will be hidden.\n"
    header += "You can change this anytime."
    await screen(update, header, InlineKeyboardMarkup(rows))


async def user_config_set(update: Update, context: ContextTypes.DEFAULT_TYPE,
                          aid: str, kind: str, value: str):
    """kind = 't' (toggle transport) or 'm' (xhttp mode). value 'all' clears the filter."""
    if not await _user_owns(update, aid):
        return await screen(update, "This account is unavailable.", kb(nav_row(home_cb="u:home", back_cb="u:me")))
    try:
        detail = as_dict(await agent("GET", f"/accounts/{aid}/detail"))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="u:home", back_cb=f"u:acc:{aid}")))
    a = detail.get("account") or {}
    allowed_t: list[str] = ["ws", "httpupgrade", "xhttp", "grpc"]
    max_protocols = 0
    try:
        plans = [p for p in as_list(await agent("GET", "/plans")) if isinstance(p, dict)]
        plan = next((p for p in plans if p.get("id") == a.get("planId")), None)
        if plan:
            at = [t for t in (plan.get("allowedTransports") or []) if t]
            if at:
                allowed_t = at
            max_protocols = int(plan.get("maxProtocols") or 0)
    except Exception:
        pass

    patch: dict = {}
    if kind == "t":
        if value == "all":
            patch["transports"] = []
        else:
            if value not in allowed_t:
                return await user_config_pick(update, context, aid)
            cur = [t.lower() for t in (a.get("transports") or [])]
            # Empty means "all allowed on" — materialize before toggling.
            if not cur:
                cur = list(allowed_t)
            if value in cur:
                cur = [t for t in cur if t != value]
            else:
                cur.append(value)
                if max_protocols > 0 and len(cur) > max_protocols:
                    # Drop the oldest pick to make room.
                    cur = cur[-max_protocols:]
            # If user turned everything off, keep at least one to avoid an empty config.
            if not cur:
                cur = [value]
            patch["transports"] = cur
    else:
        valid = {m for m, _ in XHTTP_MODES}
        cur_m = [m.strip().lower() for m in (a.get("xhttpMode") or "auto").split(",") if m.strip() in valid]
        if not cur_m:
            cur_m = ["auto"]
        if value in cur_m:
            cur_m = [m for m in cur_m if m != value]
        else:
            cur_m.append(value)
        if not cur_m:
            cur_m = [value]
        patch["xhttpMode"] = ",".join(cur_m)
    try:
        await agent("PATCH", f"/accounts/{aid}", json=patch)
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="u:home", back_cb=f"u:acc:{aid}")))
    return await user_config_pick(update, context, aid)





# ---- Trial ------------------------------------------------------------------
async def user_trial(update: Update, context: ContextTypes.DEFAULT_TYPE):
    u = await get_user_ctx(update)
    if not u.get("trialsEnabled"):
        return await screen(update,
            hero("🎁 Free Trial", "Trials are currently disabled")
            + "\n<i>Grab a paid plan to get started right away.</i>",
            kb([InlineKeyboardButton("🛒 Buy a plan", callback_data="u:buy")],
               nav_row(home_cb="u:home")))
    if not u.get("canTrial"):
        return await screen(update,
            hero("🎁 Free Trial", "You've already used your free trial")
            + "\n<i>Message support if you need a reset — or grab a paid plan.</i>",
            kb([InlineKeyboardButton("💬 Support", callback_data="u:sup"),
                InlineKeyboardButton("🛒 Buy", callback_data="u:buy")],
               nav_row(home_cb="u:home")))
    rows = [[InlineKeyboardButton(label, callback_data=f"u:trial:{code}")]
            for code, label in PROTOCOLS]
    rows.append(nav_row(home_cb="u:home"))
    mins = int(u.get('trialMinutes', 60) or 60)
    qmb = int(u.get('trialQuotaMb', 10240) or 10240)
    dur = f"{mins//60} h" if mins >= 60 and mins % 60 == 0 else f"{mins} min"
    quota = f"{qmb//1024} GB" if qmb >= 1024 and qmb % 1024 == 0 else f"{qmb} MB"
    body = (
        hero("🎁 Free Trial", "Try it before you buy — one per user")
        + f"\n⏱  <b>Duration</b>   {dur}"
        + f"\n📶  <b>Quota</b>      {quota}"
        + f"\n🌐  <b>Access</b>     All regions · full speed"
        + section("Pick a protocol")
        + "\n<i>Choose what you want to try:</i>"
    )
    await screen(update, body, InlineKeyboardMarkup(rows))



async def user_trial_create(update: Update, context: ContextTypes.DEFAULT_TYPE, proto: str):
    u = update.effective_user
    try:
        res = as_dict(await agent("POST", "/bot/trial", json={
            "telegramId": str(u.id),
            "telegramName": f"@{u.username}" if u.username else (u.full_name or ""),
            "protocol": proto,
        }))
    except Exception as e:
        return await screen(update, f"❌ Couldn't create trial:\n<i>{h(_clean_err(e))}</i>",
                            kb(nav_row(home_cb="u:home")))
    a = as_dict(res.get("account"))
    login = a.get("loginUsername") or a.get("username") or ""
    if a.get("password"):
        secret_line = f"Password: <code>{h(a['password'])}</code>\n"
    elif a.get("uuid"):
        secret_line = f"UUID: <code>{h(a['uuid'])}</code>\n"
    else:
        secret_line = ""
    text = (
        f"✅ <b>Trial created</b>\n"
        f"Protocol: <b>{proto.upper()}</b>\n"
        f"Username: <code>{h(login)}</code>\n"
        f"{secret_line}"
        f"Expires in <b>{res['minutes']} minutes</b>.\n\n"
        f"Tap <b>My Accounts</b> for the full config."
    )
    await screen(update, text, kb(
        [InlineKeyboardButton("📱 My subscriptions", callback_data="u:me")],
        nav_row(home_cb="u:home"),
    ))
    await _notify_admins(context, (
        f"🎁 <b>Trial created</b>\n"
        f"User: {h(u.full_name)} (<code>{u.id}</code>)\n"
        f"Protocol: <b>{proto.upper()}</b> · Username: <code>{h(a['username'])}</code>"
    ))


# ---- Buy flow ---------------------------------------------------------------
CATALOG_PAGE_SIZE = 6


async def _catalog(update: Update) -> dict:
    payload = as_dict(await agent("GET", "/bot/catalog", params={"telegram_id": str(update.effective_user.id)}))
    if not isinstance(payload.get("plans"), list):
        raise PanelError("Plans are temporarily unavailable. Try again in a moment.")
    return payload


def _plan_protocol_choices(plan: dict) -> list[tuple[str, str]]:
    options = plan.get("availableProtocols") or []
    return [
        (option, " + ".join(PROTO_LABEL.get(part, part.upper()) for part in option.split(",")))
        for option in options if isinstance(option, str) and option
    ]


def _buy_plan_is_cdn_only(context: ContextTypes.DEFAULT_TYPE) -> bool:
    buy = as_dict(context.user_data.get("buy"))
    return bool(as_dict(buy.get("plan")).get("cdnOnly"))


def _plan_price(plan: dict, catalog: dict) -> str:
    return f"{catalog.get('symbol') or '$'}{int(plan.get('amountUserCents') or 0) / 100:,.2f}"


def _plan_rows(plans: list[dict], catalog: dict, page: int, *, pick: str = "plan", browse: str = "buy") -> list[list[InlineKeyboardButton]]:
    start = page * CATALOG_PAGE_SIZE
    rows = []
    for plan in plans[start:start + CATALOG_PAGE_SIZE]:
        name = str(plan.get("name") or "Plan")[:55]
        rows.append([InlineKeyboardButton(
            f"{name} · {_plan_price(plan, catalog)} · {plan.get('durationDays') or 0}d",
            callback_data=f"u:{pick}:{plan['id']}",
        )])
    pager = []
    if page:
        pager.append(InlineKeyboardButton("‹ Previous", callback_data=f"u:{browse}:{page - 1}"))
    if start + CATALOG_PAGE_SIZE < len(plans):
        pager.append(InlineKeyboardButton("Next ›", callback_data=f"u:{browse}:{page + 1}"))
    if pager:
        rows.append(pager)
    return rows


async def user_buy(update: Update, context: ContextTypes.DEFAULT_TYPE, page: int = 0):
    await refresh_edition()
    me = await get_user_ctx(update)
    if not feat(me, "buy") or (not feat(me, "botReplies") and not me.get("isAdmin")):
        return await screen(update, hero("VPN plans", "Purchasing is currently unavailable."), kb(nav_row(home_cb="u:home")))
    context.user_data.pop("awaiting", None)
    context.user_data.pop("buy", None)
    try:
        catalog = await _catalog(update)
    except PanelError as error:
        return await screen(update, hero("VPN plans", h(error)), kb(nav_row(home_cb="u:home", refresh_cb="u:buy")))
    plans = [p for p in catalog["plans"] if isinstance(p, dict) and p.get("active") and p.get("id")]
    if not plans:
        return await screen(update, hero("VPN plans", "There are no active plans right now."), kb(nav_row(home_cb="u:home", refresh_cb="u:buy")))
    pages = (len(plans) + CATALOG_PAGE_SIZE - 1) // CATALOG_PAGE_SIZE
    page = min(max(0, page), pages - 1)
    rows = _plan_rows(plans, catalog, page)
    rows.append(nav_row(home_cb="u:home", back_cb="u:billing"))
    await screen(update, hero("🛒 VPN plans", f"{h(catalog.get('currency'))} · Page {page + 1} of {pages}") +
                 "\nSelect a plan to review its limits and price.", InlineKeyboardMarkup(rows))


async def user_plan_pick(update: Update, context: ContextTypes.DEFAULT_TYPE, plan_id: str):
    me = await get_user_ctx(update)
    if not feat(me, "buy") or (not feat(me, "botReplies") and not me.get("isAdmin")):
        return await screen(update, hero("VPN plans", "Purchasing is currently unavailable."), kb(nav_row(home_cb="u:home")))
    context.user_data.pop("awaiting", None)
    catalog = await _catalog(update)
    plan = next((p for p in catalog["plans"] if isinstance(p, dict) and p.get("id") == plan_id and p.get("active")), None)
    if not plan:
        context.user_data.pop("buy", None)
        return await screen(update, hero("Plan unavailable", "This plan may have been changed or removed."),
                            kb(nav_row(home_cb="u:home", back_cb="u:buy")))
    choices = _plan_protocol_choices(plan)
    if not choices:
        return await screen(update, hero("Plan unavailable", "Contact support about this plan."),
                            kb(nav_row(home_cb="u:home", back_cb="u:buy")))
    context.user_data["buy"] = {"planId": plan_id, "plan": plan}
    body = hero(h(plan.get("name")), f"{h(_plan_price(plan, catalog))} · {h(catalog.get('currency'))}")
    body += "\n" + kv("Duration", f"{int(plan.get('durationDays') or 0)} days")
    body += "\n" + kv("Data", f"{plan['quotaGb']} GB" if plan.get("quotaGb") else "Unlimited")
    body += "\n" + kv("Devices", h(plan.get("ipLimit")) if plan.get("ipLimit") else "Unlimited")
    if plan.get("cdnOnly"):
        body += "\n\n⚡ <b>Quick checkout</b> picks a username for you. Choose <b>Custom setup</b> to enter your own username."
        rows = [[InlineKeyboardButton("⚡ Quick checkout", callback_data=f"u:fast:{plan_id}")]]
        if len(choices) == 1:
            rows += [[InlineKeyboardButton("⚙️ Custom setup", callback_data=f"u:buyfor:{plan_id}:{choices[0][0]}")]]
    else:
        body += "\n\n⚡ <b>Quick checkout</b> picks the setup for you. Use <b>Custom setup</b> if you already know which protocol you want."
        rows = [[InlineKeyboardButton("⚡ Quick checkout", callback_data=f"u:fast:{plan_id}")]]
        rows += [[InlineKeyboardButton(f"⚙️ Custom setup · {label}", callback_data=f"u:buyfor:{plan_id}:{key}")]
                for key, label in choices]
    rows.append(nav_row(home_cb="u:home", back_cb="u:buy"))
    await screen(update, body, InlineKeyboardMarkup(rows))


async def _ask_username(update: Update, context: ContextTypes.DEFAULT_TYPE, note: str = ""):
    context.user_data["awaiting"] = "username"
    prefix = f"{note}\n\n" if note else ""
    await screen(update,
        f"{prefix}👤 Send a username for your subscription.\n<i>Use 3–32 letters, numbers, underscores or hyphens.</i>",
        kb(nav_row(home_cb="u:home")))


def _plan_allowed_transports_for(plan: dict, proto: str) -> list[str]:
    """Transports the plan actually allows for the chosen Xray protocol."""
    server_choices = as_dict(plan.get("transportsByProtocol")).get(proto)
    if isinstance(server_choices, list) and server_choices:
        return server_choices
    valid = [transport for transport in TRANSPORT_LABEL if proto == "vless" or not transport.startswith("reality-")]
    combos = [str(c) for c in (plan.get("allowedCombos") or []) if isinstance(c, str)]
    if combos:
        out = []
        for c in combos:
            p, _, t = c.partition(":")
            if p.strip().lower() == proto and t.strip().lower() in valid and t.strip().lower() not in out:
                out.append(t.strip().lower())
        if out:
            return out
    at = [t for t in (plan.get("allowedTransports") or []) if t in valid]
    return at or valid


def _plan_cfg_mode(plan: dict) -> str:
    """Return one of: 'free' (user picks 1), 'cherry' (user picks up to N), 'locked' (auto)."""
    combos = [c for c in (plan.get("allowedCombos") or []) if c]
    max_p = int(plan.get("maxProtocols") or 0)
    chooser = bool(plan.get("allowConfigChooser"))
    if chooser and not combos:
        return "free"
    if combos and max_p > 0:
        return "cherry"
    return "locked"


async def _maybe_pick_transports(update: Update, context: ContextTypes.DEFAULT_TYPE, plan: dict):
    """After protocol is set, decide whether to show the transport picker."""
    b = context.user_data.setdefault("buy", {})
    proto = (b.get("protocol") or "").lower()
    if plan.get("cdnOnly"):
        b["transports"] = _plan_allowed_transports_for(plan, proto) if proto in {"vless", "vmess", "trojan"} else []
        return await _ask_username(update, context)
    # Only meaningful for Xray protocols on a single-protocol plan (no bundle).
    plan_tokens = [t.strip().lower() for t in (plan.get("protocol") or "").split(",") if t.strip()]
    is_bundle = len(plan_tokens) > 1
    if is_bundle or proto not in {"vless", "vmess", "trojan"}:
        return await _ask_username(update, context)
    allowed = _plan_allowed_transports_for(plan, proto)
    mode = _plan_cfg_mode(plan)
    if mode == "locked":
        # Admin pinned the set — pass all allowed transports through.
        b["transports"] = list(allowed)
        return await _ask_username(update, context)
    limit = 1 if mode == "free" else min(int(plan.get("maxProtocols") or 1), len(allowed))
    limit = max(1, limit)
    b["_tr_allowed"] = allowed
    b["_tr_limit"] = limit
    b["transports"] = []
    return await _show_transport_picker(update, context)


async def _show_transport_picker(update: Update, context: ContextTypes.DEFAULT_TYPE):
    b = context.user_data.setdefault("buy", {})
    allowed: list[str] = list(b.get("_tr_allowed") or [])
    limit: int = int(b.get("_tr_limit") or 1)
    picked: list[str] = [t for t in (b.get("transports") or []) if t in allowed]
    proto = (b.get("protocol") or "").upper()
    rows: list[list[InlineKeyboardButton]] = []
    for t in allowed:
        on = t in picked
        rows.append([InlineKeyboardButton(
            f"{'✅' if on else '▫️'} {TRANSPORT_LABEL.get(t, t.upper())}",
            callback_data=f"u:btr:{t}")])
    if picked:
        rows.append([InlineKeyboardButton("➡️ Continue", callback_data="u:btd")])
    rows.append(nav_row(home_cb="u:home", back_cb="u:buy"))
    if limit == 1:
        header = (f"🧬 <b>Pick your config</b> — <i>{proto}</i>\n"
                  "Choose exactly <b>one</b> transport. This is locked once the account is created.")
    else:
        header = (f"🧬 <b>Pick your configs</b> — <i>{proto}</i>\n"
                  f"You can enable up to <b>{limit}</b> transport{'s' if limit != 1 else ''} — "
                  f"selected <b>{len(picked)}/{limit}</b>.\n"
                  "This selection is locked once the account is created.")
    await screen(update, header, InlineKeyboardMarkup(rows))


async def _buy_toggle_transport(update: Update, context: ContextTypes.DEFAULT_TYPE, t: str):
    b = context.user_data.setdefault("buy", {})
    allowed = list(b.get("_tr_allowed") or [])
    limit = int(b.get("_tr_limit") or 1)
    if t not in allowed:
        return await _show_transport_picker(update, context)
    picked = [x for x in (b.get("transports") or []) if x in allowed]
    if t in picked:
        picked = [x for x in picked if x != t]
    else:
        picked.append(t)
        if limit == 1:
            picked = [t]
        elif len(picked) > limit:
            picked = picked[-limit:]
    b["transports"] = picked
    return await _show_transport_picker(update, context)


async def _buy_transport_done(update: Update, context: ContextTypes.DEFAULT_TYPE):
    b = context.user_data.setdefault("buy", {})
    if not (b.get("transports") or []):
        return await _show_transport_picker(update, context)
    return await _ask_username(update, context)


async def user_buy_protocol(update: Update, context: ContextTypes.DEFAULT_TYPE, proto: str):
    b = as_dict(context.user_data.get("buy"))
    plan = as_dict(b.get("plan"))
    if not plan or proto not in {key for key, _ in _plan_protocol_choices(plan)}:
        return await user_buy(update, context)
    b["protocol"] = proto
    return await _maybe_pick_transports(update, context, plan)


async def user_quick_checkout(update: Update, context: ContextTypes.DEFAULT_TYPE, plan_id: str):
    user = await get_user_ctx(update)
    if not feat(user, "buy"):
        return await user_buy(update, context)
    purchase = as_dict(context.user_data.get("buy"))
    plan = as_dict(purchase.get("plan"))
    choices = _plan_protocol_choices(plan)
    if purchase.get("planId") != plan_id or not choices:
        return await user_plan_pick(update, context, plan_id)
    proto = next((key for key, _ in choices if key == "vless"), choices[0][0])
    transports = []
    if proto in {"vless", "vmess", "trojan"}:
        allowed = _plan_allowed_transports_for(plan, proto)
        preferred = [item for item in ("ws", "xhttp", "grpc", "httpupgrade", "tcp") if item in allowed]
        preferred.extend(item for item in allowed if item not in preferred)
        mode = _plan_cfg_mode(plan)
        limit = 1 if mode == "free" else max(1, int(plan.get("maxProtocols") or 1)) if mode == "cherry" else len(preferred)
        transports = preferred[:limit]
    context.user_data.pop("awaiting", None)
    context.user_data["buy"] = {
        "planId": plan_id, "plan": plan, "protocol": proto, "transports": transports,
        "username": "vpn-" + _uuid.uuid4().hex[:12], "password": _uuid.uuid4().hex[:20],
    }
    return await _create_order(update, context)




_CF_TLS_CHOICES  = [443, 2053, 2083, 2087, 2096, 8443]
_CF_NTLS_CHOICES = [80, 8080, 8880, 2052, 2082, 2086, 2095]


def _port_kb(kind: str, choices: List[int], back_cb: str) -> InlineKeyboardMarkup:
    rows: List[List[InlineKeyboardButton]] = []
    row: List[InlineKeyboardButton] = []
    prefix = "bpt" if kind == "tls" else "bpn"
    for p in choices:
        row.append(InlineKeyboardButton(str(p), callback_data=f"u:{prefix}:{p}"))
        if len(row) == 3:
            rows.append(row); row = []
    if row: rows.append(row)
    rows.append([InlineKeyboardButton("Use automatic port", callback_data=f"u:{prefix}:0")])
    rows.append(nav_row(home_cb="u:home", back_cb=back_cb))
    return InlineKeyboardMarkup(rows)


async def _buy_pick_tls_port(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if _buy_plan_is_cdn_only(context):
        return await _create_order(update, context)
    txt = ("🔌 <b>Pick your preferred TLS port</b>\n\n"
           "This is the port your config will show by default. You can still change it\n"
           "in your client app any time — every Cloudflare port works.")
    kbm = _port_kb("tls", _CF_TLS_CHOICES, "u:buy")
    await screen(update, txt, kbm)


async def _buy_pick_ntls_port(update: Update, context: ContextTypes.DEFAULT_TYPE):
    txt = ("🔌 <b>Pick your preferred nTLS port</b>\n\n"
           "Plain HTTP port for non-encrypted transports. You can switch later in-app.")
    kbm = _port_kb("ntls", _CF_NTLS_CHOICES, "u:buy")
    await screen(update, txt, kbm)


async def _buy_set_port(update: Update, context: ContextTypes.DEFAULT_TYPE, kind: str, port: int):
    if _buy_plan_is_cdn_only(context):
        return await _create_order(update, context)
    b = context.user_data.setdefault("buy", {})
    if kind == "tls":
        b["cfTlsPort"] = port
        return await _buy_pick_ntls_port(update, context)
    b["cfNtlsPort"] = port
    return await _create_order(update, context)


async def _create_order(update: Update, context: ContextTypes.DEFAULT_TYPE):
    u = update.effective_user
    b = context.user_data.get("buy") or {}
    # Session may have been wiped (bot restart, /cancel, stale callback from an
    # older message). Bail out with a friendly message instead of KeyError:'planId'.
    if not b.get("planId") or not b.get("username") or not b.get("password"):
        chat_id = update.effective_chat.id if update.effective_chat else u.id
        return await context.bot.send_message(
            chat_id,
            "⚠️ Your purchase session expired. Please tap <b>/buy</b> and pick your plan again.",
            parse_mode=ParseMode.HTML,
        )
    try:
        order = as_dict(await agent("POST", "/bot/order", json={
            "telegramId":   str(u.id),
            "telegramName": f"@{u.username}" if u.username else (u.full_name or ""),
            "planId":    b["planId"],
            "protocol":  b.get("protocol", ""),
            "username":  b["username"],
            "password":  b["password"],
            "cfTlsPort":  int(b.get("cfTlsPort")  or 0),
            "cfNtlsPort": int(b.get("cfNtlsPort") or 0),
            "transports": [t for t in (b.get("transports") or []) if isinstance(t, str)],

        }))
    except Exception as e:
        chat_id = update.effective_chat.id if update.effective_chat else u.id
        return await context.bot.send_message(chat_id, f"❌ {h(_clean_err(e))}", parse_mode=ParseMode.HTML)

    if not order.get("orderId"):
        return await screen(update, "Checkout is temporarily unavailable.", kb(nav_row(home_cb="u:home", back_cb="u:buy")))
    context.user_data.pop("payment_proof_order", None)
    context.user_data["order_id"] = order["orderId"]
    context.user_data["order_cache"] = {
        "orderId":         order["orderId"],
        "symbol":          order.get("symbol") or "$",
        "amountUserCents": int(order.get("amountUserCents") or order.get("amountCents") or 0),
        "currency":        order.get("currency") or "USD",
        "instructions":    order.get("instructions") or "",
        "qrUrl":           order.get("qrUrl") or "",
    }
    sym = order.get("symbol") or "$"
    amt = (order.get("amountUserCents") or order["amountCents"]) / 100
    cur = order.get("currency") or "USD"
    need_c = int(order.get("amountUserCents") or order.get("amountCents") or 0)

    rows: List[List[InlineKeyboardButton]] = []
    # Granular purchase kill switches from the panel.
    pf = await _bot_features()
    allow_prepaid = _on(pf, "buyPrepaid")
    allow_points  = _on(pf, "buyWithPoints")
    allow_real    = _on(pf, "buyWithTopup")
    allow_gifted  = _on(pf, "buyWithGifted")
    allow_cash    = _on(pf, "buyWithRealMoney")
    covered_by_points = False
    covered_by_wallet = False
    covered_by_mixed  = False
    prepaid_available = False
    pts_have = 0
    pts_need = 0
    ppu      = 1
    gifted_c = 0
    real_c   = 0
    try:
        me = await get_user_ctx(update)
        pts_need = int(order.get("pointsNeeded") or 0)
        pts_have = int(me.get("points", 0) or 0)
        ppu = float(me.get("pointsPerUnit") or order.get("pointsPerUnit") or 1)
        if allow_points and pts_need > 0 and pts_have >= pts_need:
            covered_by_points = True
            rows.append([InlineKeyboardButton(
                f"💎 Pay with points ({pts_have} · need {pts_need})",
                callback_data=f"u:pts:{order['orderId']}")])
    except Exception:
        pass

    # Offer wallet balance / prepaid credit if available — split gifted vs real
    try:
        w = as_dict(await agent("GET", f"/bot/wallet/{update.effective_user.id}"))
        gifted_c = int(w.get("moneyGiftedCents") or 0) if allow_gifted else 0
        real_c   = int(w.get("moneyRealCents")   or 0) if allow_real else 0
        money_c  = gifted_c + real_c


        balances = [
            (gifted_c, "Pay with gifted top-up", "pmg"),
            (real_c, "Pay with paid top-up", "pmr"),
        ]
        for available, label, action in sorted(balances, key=lambda balance: -balance[0]):
            if available > 0 and available >= need_c:
                rows.append([InlineKeyboardButton(
                    f"{label} ({sym}{available / 100:,.2f})",
                    callback_data=f"u:{action}:{order['orderId']}",
                )])
                covered_by_wallet = True

        # Combined top-up: gifted + real covers the price when neither alone can.
        if need_c > 0 and not covered_by_wallet and money_c >= need_c and gifted_c > 0 and real_c > 0:
            rows.append([InlineKeyboardButton(
                f"🔀 Combined top-up: gifted ${gifted_c/100:.2f} + real ${real_c/100:.2f}",
                callback_data=f"u:pm:{order['orderId']}")])
            covered_by_wallet = True

        # Combined wallet + points: convert points at pointsPerUnit rate.
        # Offer a distinct button per combo so the user picks *which* buckets fund the order.
        pts_worth_c = (pts_have * 100) // max(1, ppu)
        def _pts_for(rem_c: int) -> int:
            return (rem_c * ppu + 99) // 100 if rem_c > 0 else 0

        combos_added = False
        if allow_points and need_c > 0 and not covered_by_points and pts_have > 0:
            # real-top-up + points
            if (not covered_by_wallet and real_c > 0 and real_c < need_c
                    and (real_c + pts_worth_c) >= need_c):
                pu = _pts_for(need_c - real_c)
                rows.append([InlineKeyboardButton(
                    f"💵➕💎 Top-up ${real_c/100:.2f} + {pu} pts",
                    callback_data=f"u:pmxr:{order['orderId']}")])
                combos_added = True
            # gifted-top-up + points
            if (not covered_by_wallet and gifted_c > 0 and gifted_c < need_c
                    and (gifted_c + pts_worth_c) >= need_c):
                pu = _pts_for(need_c - gifted_c)
                rows.append([InlineKeyboardButton(
                    f"🎁➕💎 Gifted ${gifted_c/100:.2f} + {pu} pts",
                    callback_data=f"u:pmxg:{order['orderId']}")])
                combos_added = True
            # gifted + real + points (only when both money buckets exist and combo needed)
            if (not covered_by_wallet and money_c < need_c and gifted_c > 0 and real_c > 0
                    and (money_c + pts_worth_c) >= need_c):
                pu = _pts_for(need_c - money_c)
                rows.append([InlineKeyboardButton(
                    f"🎁➕💵➕💎 Gifted ${gifted_c/100:.2f} + Top-up ${real_c/100:.2f} + {pu} pts",
                    callback_data=f"u:pmix:{order['orderId']}")])
                combos_added = True
            # Fallback: single-bucket wallet already covers, but combined_c also covers
            # (kept for backward compat — happens only if none of the above triggered).
            if (not combos_added and not covered_by_wallet
                    and (money_c + pts_worth_c) >= need_c and money_c > 0):
                pu = _pts_for(need_c - money_c)
                rows.append([InlineKeyboardButton(
                    f"💠 Combo: wallet ${money_c/100:.2f} + {pu} pts",
                    callback_data=f"u:pmix:{order['orderId']}")])
                combos_added = True

        if combos_added:
            covered_by_mixed = True

        plan_id = context.user_data.get("buy", {}).get("planId") or ""
        if allow_prepaid:
            for bkt in as_list(w.get("prepaidByPlan")):
                if str(bkt.get("planId")) == str(plan_id) and int(bkt.get("qty") or 0) > 0:
                    prepaid_available = True
                    # Prepaid plan credit is the fastest, cheapest path — surface it
                    # at the TOP of the button list no matter what other buckets exist.
                    rows.insert(0, [InlineKeyboardButton(
                        f"📦 Use Prepaid plan ({bkt['qty']} left)",
                        callback_data=f"u:pp:{order['orderId']}")])
                    break
    except Exception:
        pass

    # Real-money payment (screenshot) unless the panel turned it off.
    if allow_cash:
        rows.append([InlineKeyboardButton(
            "💳 Pay with real money (send screenshot)",
            callback_data=f"u:pcash:{order['orderId']}")])


    instant = covered_by_points or covered_by_wallet or covered_by_mixed or prepaid_available
    if instant:
        tail = "⚡ Choose an available balance, points or prepaid credit for instant checkout."
        if allow_cash:
            tail += "\n💳 You can also pay directly and send a screenshot for review."
    elif allow_cash:
        tail = "💳 Tap <b>Pay with real money</b> for payment instructions and to submit a screenshot."
    else:
        tail = "💬 No payment method is available for this order. Open Wallet or contact Support."
    text = (
        f"🧾 <b>Order {h(order['orderId'])}</b>\n"
        f"Plan: <b>{h(order['planName'])}</b> · {order['durationDays']}d\n"
        f"Amount: <b>{sym}{amt:.2f} {cur}</b>\n\n"
        f"{tail}"
    )

    rows.append([InlineKeyboardButton("🏠 Home", callback_data="u:home")])
    markup = InlineKeyboardMarkup(rows)
    qr = order.get("qrUrl")
    chat_id = update.effective_chat.id if update.effective_chat else u.id
    if allow_cash and qr and qr.startswith("http") and not instant:
        await context.bot.send_photo(chat_id, qr, caption=text, parse_mode=ParseMode.HTML, reply_markup=markup)
    else:
        await context.bot.send_message(chat_id, text, parse_mode=ParseMode.HTML, reply_markup=markup)


    # Admin gets notified only after the user actually uploads the payment
    # screenshot (see backend /bot/order/screenshot handler) or when an instant
    # wallet/points payment succeeds — no notification for empty pending orders.


async def user_pay_points(update: Update, context: ContextTypes.DEFAULT_TYPE, oid: str):
    try:
        res = as_dict(await agent("POST", "/bot/order/pay-points",
                          json={"telegramId": str(update.effective_user.id), "orderId": oid}))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="u:home")))
    context.user_data.pop("order_id", None)
    context.user_data.pop("payment_proof_order", None)
    await screen(update,
        f"✅ Payment confirmed · <b>{int(res.get('pointsSpent') or 0)} points</b>\n"
        + ("⏳ Setup is pending. Check My subscriptions for updates." if res.get("pendingProtocols")
           else "📱 Open My subscriptions and choose Open in browser to connect."),
        kb([InlineKeyboardButton("📱 My subscriptions", callback_data="u:me")],
           nav_row(home_cb="u:home")))



# ---- Referrals --------------------------------------------------------------
def _fmt_money_cents(cents: int, sym: str = "$") -> str:
    try:
        c = int(cents or 0)
    except Exception:
        c = 0
    if c <= 0:
        return ""
    return f"{sym}{c/100:.2f}"


def _rewards_received_block(u: dict) -> str:
    """Show what the user actually received: welcome bonus + milestones hit."""
    sym = u.get("currencySymbol") or "$"
    rr = u.get("rewardsReceived") or {}
    lines: list[str] = []

    wb = rr.get("welcome") or {}
    if wb.get("received"):
        bits = []
        if int(wb.get("points") or 0) > 0:   bits.append(f"+{int(wb['points'])} pts")
        if int(wb.get("topupCents") or 0) > 0:
            bits.append(f"+{_fmt_money_cents(int(wb['topupCents']), sym)} top-up")
        pl = wb.get("plans") or []
        if pl: bits.append(f"🎁 {len(pl)}× plan gift")
        lines.append(f"\n🎉 <b>Welcome bonus</b>   {' · '.join(bits) if bits else 'granted'}")
        lines.append("\n<i>Auto-credited when you first started the bot.</i>")
    else:
        wb_cfg = u.get("welcomeBonus") or {}
        if wb_cfg.get("enabled"):
            lines.append("\n🎉 <b>Welcome bonus</b>   <i>not yet applied</i>")
        else:
            lines.append("\n<i>No welcome bonus is active right now.</i>")

    ms = rr.get("milestones") or []
    if ms:
        lines.append("\n")
        lines.append(f"\n🏆 <b>Milestones reached</b>  ·  {len(ms)}")
        for m in ms[:6]:
            bits = []
            if int(m.get("points") or 0) > 0: bits.append(f"+{int(m['points'])} pts")
            if int(m.get("topupCents") or 0) > 0:
                bits.append(f"+{_fmt_money_cents(int(m['topupCents']), sym)} top-up")
            if m.get("plans"): bits.append(f"🎁 {len(m['plans'])}× plan")
            lines.append(f"\n• <b>{int(m.get('count') or 0)} referrals</b> → {' · '.join(bits) if bits else 'unlocked'}")
        lines.append("\n<i>See each gift as a GIFT invoice in your billing history.</i>")
    else:
        refs = int(rr.get("referrals") or 0)
        if refs > 0:
            lines.append(f"\n<i>No milestone reached yet — keep inviting to unlock more rewards.</i>")

    ref_pts = int(rr.get("referralPts") or 0)
    ref_top = int(rr.get("referralTop") or 0)
    if ref_pts > 0 or ref_top > 0:
        bits = []
        if ref_pts > 0: bits.append(f"+{ref_pts} pts")
        if ref_top > 0: bits.append(f"+{_fmt_money_cents(ref_top, sym)} top-up")
        lines.append(f"\n\n🤝 <b>From referrals total</b>   {' · '.join(bits)}")

    return "".join(lines) if lines else "\n<i>No rewards received yet.</i>"


def _referral_howto(u: dict) -> str:
    rewards = u.get("referralRewards") or {}
    per = rewards.get("perReferrer") or {}
    enabled = rewards.get("enabled") is not False
    symbol = h(u.get("currencySymbol") or "$")

    def benefit(rule: dict) -> str:
        parts = []
        if int(rule.get("points") or 0) > 0:
            parts.append(f"{int(rule['points']):,} points")
        if int(rule.get("topupCents") or 0) > 0:
            parts.append(f"{_fmt_money_cents(int(rule['topupCents']), symbol)} wallet credit")
        plans = rule.get("planIds") or ([rule["planId"]] if rule.get("planId") else [])
        if plans:
            parts.append(f"{len(plans)} prepaid plan credit{'s' if len(plans) != 1 else ''}")
        return " + ".join(parts)

    lines = ["📌 Share your link. When a new friend opens it and taps <b>Start</b>, the bot records the invite."]
    if enabled and benefit(per):
        lines.append(f"🎁 <b>Per friend</b>  {benefit(per)}")
    elif int(u.get("pointsPerReferrer") or 0) > 0:
        lines.append(f"🎁 <b>Per eligible friend</b>  {int(u['pointsPerReferrer']):,} points")
    for level in (rewards.get("milestones") or [])[:8] if enabled else []:
        reward = benefit(level)
        count = int(level.get("count") or 0)
        if count > 0 and reward:
            lines.append(f"🏆 <b>{count} invites</b>  {reward}")
    lines.append("⭐ Apply points at checkout. Only new users can be referred.")
    return "\n".join(lines)


async def user_ref(update: Update, context: ContextTypes.DEFAULT_TYPE):
    u = await get_user_ctx(update)
    code = str(u.get("referralCode") or "")
    if not u.get("referralEnabled") or not code:
        return await screen(update, hero("🤝 Invite & earn", "Referrals are currently unavailable."), kb(nav_row(home_cb="u:home")))
    username = context.bot.username
    link = f"https://t.me/{username}?start={code}"
    points = int(u.get("points") or 0)
    count = int(u.get("referralCount") or 0)
    cap = int(u.get("refMaxPerUser") or 0)
    body = hero("🤝 Invite & earn", f"👥 {count:,} invited   ·   ⭐ {points:,} points available")
    body += "\n\n" + _referral_howto(u)
    if cap > 0:
        body += f"\n👥 Invite limit  <b>{cap:,}</b>"
    rows = []
    if u.get("referralCapped"):
        body += "\n\n🔒 You’ve reached your invite limit."
    else:
        body += f"\n\n🔗 <b>Your invite link</b>\n<code>{h(link)}</code>"
        share = urlencode({"url": link, "text": f"Join me on {BRAND_NAME}"})
        rows.append([InlineKeyboardButton("📤 Share invite link", url=f"https://t.me/share/url?{share}")])
    rows.append(nav_row(home_cb="u:home", refresh_cb="u:ref"))
    await screen(update, body, kb(*rows))


async def user_currency(update: Update, context: ContextTypes.DEFAULT_TYPE, cur: str):
    try:
        await agent("POST", "/bot/user/currency",
                    json={"telegramId": str(update.effective_user.id), "currency": cur})
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="u:home")))
    await user_home(update, context)


# ---- Profile ----------------------------------------------------------------
async def user_profile(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """
    VPN-focused profile. Intentionally omits shopping metrics like
    Total Spent / First Purchase / Purchases / Gifts Received /
    Subscriptions Bought. Shows only what a VPN customer cares about:
    identity, active accounts, live devices, expiry snapshot, trial,
    referral link, and notification preferences.
    """
    tg = str(update.effective_user.id)
    tgu = update.effective_user
    try:
        u = await get_user_ctx(update)
    except Exception as e:
        return await screen(update, f"⚠️ <code>{h(_clean_err(e))}</code>",
                            kb(nav_row(home_cb="u:home")))

    # Gather VPN-focused stats
    accts: List[dict] = []
    try:
        accts = [a for a in as_list(await agent(
            "GET", f"/bot/accounts/{tg}")) if isinstance(a, dict)]
    except Exception:
        pass

    total_acct   = len(accts)
    active_acct  = sum(1 for a in accts if (a.get("status") or "") == "active")
    online_acct  = sum(1 for a in accts if a.get("online"))
    devices      = sum(int(a.get("onlineDevices") or a.get("online") or 0) for a in accts)
    used_bytes   = sum(int(a.get("usedBytes") or 0) for a in accts)
    trial_active = any((a.get("status") == "trial") or a.get("trial") for a in accts)
    next_expiry  = min((a.get("expiresAt") or "" for a in accts if a.get("expiresAt")),
                       default="")

    # Bot notification prefs (best-effort — falls back to "on")
    notif_dm = "🔔 On"
    try:
        prefs = as_dict(await agent("GET", f"/bot/users/{tg}/prefs"))
        if prefs.get("dmMuted"):
            notif_dm = "🔕 Muted"
    except Exception:
        pass

    # Referral
    ref_code = (u.get("referralCode") or u.get("refCode") or "").strip()
    bot_username = context.bot.username if context.bot else ""
    ref_link = f"https://t.me/{bot_username}?start=ref_{ref_code}" if (ref_code and bot_username) else ""

    joined  = rel_time((u.get("createdAt") or u.get("joined_at") or ""))
    display = tgu.full_name or (tgu.username or "")
    handle  = f"@{tgu.username}" if tgu.username else "—"
    trial_pill = "🎁 <b>Trial active</b>" if trial_active else "—"

    text = (
        hero(f"👤 {h(display) or 'Your Profile'}",
             f"{avatar_glyph(display)}  ·  {h(handle)}")
        + section("📇 Identity")
        + f"\n<b>Name</b>       {h(display)}"
        + f"\n<b>Handle</b>     {h(handle)}"
        + f"\n<b>Telegram</b>   <code>{tgu.id}</code>"
        + f"\n<b>Language</b>   {h((tgu.language_code or '—').upper())}"
        + f"\n<b>Member since</b>  {h(joined)}"

        + section("🛡 VPN status")
        + f"\n📦 <b>{total_acct}</b> accounts   ·   🔵 <b>{active_acct}</b> active   ·   🟢 <b>{online_acct}</b> online"
        + f"\n📱 <b>{devices}</b> connected devices right now"
        + f"\n📊 <b>{fmt_bytes(used_bytes)}</b> traffic used"
        + (f"\n⏳ <b>Next expiry</b>  {h(time_left(next_expiry))}" if next_expiry else "")
        + f"\n🎁 <b>Trial</b>  {trial_pill}"

        + section("🤝 Referral")
        + (f"\n<b>Code</b>   <code>{h(ref_code)}</code>" if ref_code else "\n<i>No referral code assigned yet.</i>")
        + (f"\n<b>Link</b>   <code>{h(ref_link)}</code>" if ref_link else "")
        + f"\n<b>Friends invited</b>   <b>{int(u.get('referralsCount') or (u.get('rewardsReceived') or {}).get('referrals') or 0)}</b>"

        + section("🎁 Rewards received")
        + _rewards_received_block(u)

        + section("🔔 Notifications")
        + f"\n<b>Direct messages</b>   {notif_dm}"
        + f"\n<i>Expiry, quota and admin alerts arrive here.</i>"
    )


    controls = kb(
        [InlineKeyboardButton("📱 My subscriptions", callback_data="u:me"),
         InlineKeyboardButton("🕓 Activity",    callback_data="u:act")],
        [InlineKeyboardButton("🤝 Referrals",   callback_data="u:ref"),
         InlineKeyboardButton("💬 Support",     callback_data="u:sup")],
        nav_row(home_cb="u:home", refresh_cb="u:prof"),
    )
    await screen(update, text, controls)


# ---- Activity feed (VPN-only) ----------------------------------------------
# Intentionally excludes payment/points/purchase events — those belong in
# billing, not in a VPN customer's activity timeline.
_ACT_ICON = {
    "account.create":     "✨",
    "account.renew":      "🔄",
    "account.suspend":    "⛔",
    "account.unsuspend":  "✅",
    "account.delete":     "🗑",
    "account.reset":      "♻️",
    "account.expire":     "⏰",
    "account.iplimit":    "🚧",
    "trial.create":       "🎁",
    "referral.earn":      "🤝",
    "support.reply":      "💬",
    "notification.sent":  "🔔",
}
_VPN_ACTIONS = set(_ACT_ICON.keys())

async def user_activity(update: Update, context: ContextTypes.DEFAULT_TYPE):
    tg = str(update.effective_user.id)
    try:
        act = as_dict(await agent("GET", f"/bot/admin/users/{tg}/activity?limit=50"))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="u:home")))
    events: List[tuple] = []
    # Only VPN-relevant log entries — filter out billing/points chatter
    for lg in as_list(act.get("logs")):
        if not isinstance(lg, dict): continue
        action = (lg.get("action") or "").lower()
        if action and action not in _VPN_ACTIONS and not action.startswith("account."):
            continue
        icon = _ACT_ICON.get(action, "•")
        msg = lg.get("message") or action or "event"
        events.append((lg.get("ts") or "", f"{icon} {h(msg)}"))
    # Trial creation is a VPN event even when it comes as a separate feed
    if act.get("profile", {}).get("trial_used_at"):
        events.append((act["profile"]["trial_used_at"], "🎁 <b>Free trial</b> activated"))

    events.sort(key=lambda x: x[0] or "", reverse=True)
    events = events[:25]
    if not events:
        body = hero("🕓 Activity", "Your VPN timeline") + "\n<i>No VPN activity yet — create an account to get started.</i>"
    else:
        rows_txt = [hero("🕓 Activity", f"Latest {len(events)} VPN events")]
        for ts, msg in events:
            rows_txt.append(f"{msg}\n      <i>{h(rel_time(ts))}</i>")
        body = "\n".join(rows_txt)

    await screen(update, body, kb(
        [InlineKeyboardButton("📦 Accounts", callback_data="u:me"),
         InlineKeyboardButton("👤 Profile",  callback_data="u:prof")],
        nav_row(home_cb="u:home", refresh_cb="u:act")))


# ---- Support: persistent ticket intake mode ---------------------------------
async def user_support(update: Update, context: ContextTypes.DEFAULT_TYPE):
    s = {}
    settings, bot = await asyncio.gather(agent("GET", "/settings"), agent("GET", "/bot"), return_exceptions=True)
    s = as_dict(settings)
    bot_settings = as_dict(bot)
    role = context.application.bot_data.get("role", "main")
    sup_user = (bot_settings.get("supportBotUsername") or "").strip().lstrip("@")
    # On the MAIN bot, if a dedicated support bot is configured, hand the
    # user off to it via a deep link so support chats stay in their own DM.
    if role == "main" and sup_user:
        u = update.effective_user
        deep = f"https://t.me/{sup_user}?start=support_{u.id if u else ''}"
        body = (hero("Support", f"@{h(sup_user)}")
                + "\nOpen the support bot, tap <b>Start</b>, then send your message or attach a file.")
        return await screen(update, body, kb(
            [InlineKeyboardButton("💬 Open Support Bot", url=deep)],
            nav_row(home_cb="u:home")))
    active = await _ticket_is_open(update.effective_user.id)
    header = hero("🎫 Support Tickets",
                  "Send a request now — admins can reply anytime")
    lines = [header]
    ch_lines = []
    if s.get("contactTelegram"): ch_lines.append(f"👤 Telegram DM   {h(s['contactTelegram'])}")
    if s.get("contactWhatsapp"): ch_lines.append(f"📱 WhatsApp       {h(s['contactWhatsapp'])}")
    if ch_lines:
        lines.append(section("📇 Other channels"))
        lines.extend(ch_lines)
    if active:
        lines.append("\n🎫 <b>Your ticket is ready.</b>\n<i>Send any details or files. You do not need to stay online for a reply.</i>")
        controls = kb(
            [InlineKeyboardButton("✅ Finish sending", callback_data="u:sup:end")],
            nav_row(home_cb="u:home"))
    else:
        lines.append("\n💡 <i>Open a ticket and leave your message. An admin can reply here at any time.</i>")
        controls = kb(
            [InlineKeyboardButton("🎫 Open ticket", callback_data="u:sup:new")],
            nav_row(home_cb="u:home"))
    await screen(update, "\n".join(lines), controls)


async def user_support_new(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await agent("POST", f"/bot/support/ticket/{update.effective_user.id}/open")
    await screen(update,
        hero("Support chat", "Send a message, screenshot, voice note, or file here.")
        + "\nWe’ll reply in this chat. You can return to the menu while you wait.",
        kb([InlineKeyboardButton("Leave support chat", callback_data="u:sup:end")],
           nav_row(home_cb="u:home")))


async def user_support_end(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await screen(update,
        hero("Back from support", "You’ll still receive replies here.")
        + "\nYour ticket stays open until an admin closes it.",
        kb([InlineKeyboardButton("Open support chat", callback_data="u:sup:new")],
           nav_row(home_cb="u:home")))


# ---- Dedicated support bot (role="support") --------------------------------
async def support_cmd_start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Welcome screen on the dedicated support bot. Every message the user
    sends here is relayed straight to admins — no menus, no wallet, no
    plans. Just chat."""
    u = update.effective_user
    name = (u.full_name if u else "") or ""
    # Admin opening the support bot: greet as admin, do NOT open a user
    # support ticket. Admin replies to users still work via the panel/DM.
    if await is_admin(update):
        context.user_data.pop("awaiting", None)
        admin_body = (
            f"👋 <b>Hello Admin {h(name)}</b>\n\n"
            "🛠️ <b>Support bot is online.</b>\n"
            "<i>Users who message this bot will land in the web support panel"
            " and you'll get a Telegram notification with a</i> <b>Reply</b>"
            " <i>button.</i>\n\n"
            "This bot has no admin menu — manage tickets from the web panel"
            " or reply from the main bot as usual."
        )
        if update.message:
            await update.message.reply_text(admin_body, parse_mode=ParseMode.HTML)
        elif update.callback_query:
            await update.callback_query.answer()
            await update.callback_query.message.reply_text(admin_body, parse_mode=ParseMode.HTML)
        return
    await agent("POST", f"/bot/support/ticket/{u.id}/open")
    body = (
        f"👋 <b>Hi {h(name)} — you're connected to support.</b>\n\n"
        "✅ <b>Chat is now open.</b>\n"
        "<i>Just type your message below and hit send — admins are notified"
        " in Telegram and on the web panel instantly.</i>\n\n"
        "You can send <b>text, screenshots, voice notes, video, or files</b> — "
        "an admin will reply right here.\n\n"
        "Your ticket stays open until an admin closes it."
    )
    if update.message:
        await update.message.reply_text(body, parse_mode=ParseMode.HTML)
    elif update.callback_query:
        await update.callback_query.answer()
        await update.callback_query.message.reply_text(body, parse_mode=ParseMode.HTML)
    # Tag this Telegram user's preferred bot as "support" so panel replies
    # try the support token first (Telegram won't let the main bot DM users
    # who only opened the support bot — that's what leaves messages Queued).
    try:
        await agent("POST", "/support/register", json={
            "telegramId": str(u.id if u else ""),
            "bot": "support",
            "userName": (name or (u.username if u else "") or "")[:120],
        })
    except Exception as e:
        log.debug("support register failed: %s", e)
    # Log a "chat opened" system entry so admins see the new ticket on the
    # web support panel immediately, even before the user types anything.
    try:
        await agent("POST", "/support/append", json={
            "telegramId": str(u.id if u else ""),
            "userName": (name or (u.username if u else "") or "")[:120],
            "direction": "in",
            "text": "🟢 User opened the support chat.",
            "system": True,
        })
    except Exception as e:
        log.debug("support open-log failed: %s", e)



async def support_cmd_cancel(update: Update, context: ContextTypes.DEFAULT_TYPE):
    context.user_data.pop("awaiting", None)
    await update.message.reply_text(
        "Your ticket stays open until an admin closes it.")


async def support_on_message(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Every user message on the support bot is a support ticket entry.
    Relay to admins and give the user an immediate confirmation.
    Admins can also reply to tickets directly from the support bot after
    tapping the "Reply" button on a relayed ticket."""
    m = update.message
    if not m:
        return
    admin_id = update.effective_user.id if update.effective_user else 0
    if admin_id and await is_admin(update):
        # Admin has an active reply route → deliver to the target user.
        if admin_id in _REPLY_ROUTES:
            target = _REPLY_ROUTES.pop(admin_id)
            body = (m.text or m.caption or "").strip()
            try:
                if body:
                    await context.bot.send_message(
                        target,
                        f"↩️ <b>Admin reply</b>\n\n{h(body)}",
                        parse_mode=ParseMode.HTML)
                if (m.photo or m.document or m.video or m.voice
                        or m.audio or m.animation or m.sticker):
                    if not body:
                        await context.bot.send_message(
                            target, "↩️ <b>Admin reply</b>",
                            parse_mode=ParseMode.HTML)
                    await context.bot.copy_message(
                        chat_id=target,
                        from_chat_id=m.chat_id,
                        message_id=m.message_id)
                await m.reply_text(
                    "✅ Reply delivered.\n<i>Mute this user if they're spamming:</i>",
                    parse_mode=ParseMode.HTML,
                    reply_markup=_mute_actions_kb(target))
                await _persist_admin_reply(target, m, source="bot", bot_tag="support")
            except Exception as e:
                await m.reply_text(f"❌ {h(_clean_err(e))}")
            return
        # No active reply route → guide them to tap Reply first.
        await m.reply_text(
            "🛠️ Tap <b>↩️ Reply</b> on a ticket above first, then type your"
            " reply here. Or use the web support panel.",
            parse_mode=ParseMode.HTML)
        return
    if not await _maybe_user_support_chat(update, context):
        await m.reply_text("🎫 Send /start to open a support ticket.")


# --- Support mute helpers (spam control) -----------------------------------
_MUTE_PRESETS = [(60, "1h"), (24 * 60, "1d"), (7 * 24 * 60, "1w"), (30 * 24 * 60, "1mo")]


def _mute_actions_kb(tg: int | str) -> InlineKeyboardMarkup:
    row1 = [InlineKeyboardButton(f"🔕 Mute {lbl}", callback_data=f"a:smu:{tg}:{m}")
            for m, lbl in _MUTE_PRESETS[:2]]
    row2 = [InlineKeyboardButton(f"🔕 Mute {lbl}", callback_data=f"a:smu:{tg}:{m}")
            for m, lbl in _MUTE_PRESETS[2:]]
    row3 = [InlineKeyboardButton("🔔 Unmute", callback_data=f"a:smu:{tg}:0")]
    return InlineKeyboardMarkup([row1, row2, row3])


async def _apply_support_mute(update: Update, context: ContextTypes.DEFAULT_TYPE,
                              tg: str, minutes: int) -> None:
    q = update.callback_query
    admin = update.effective_user
    try:
        res = as_dict(await agent("POST", "/support/mute", json={
            "telegramId": str(tg), "minutes": int(minutes),
            "actor": f"tg:{admin.id}" if admin else "bot",
        }))
    except Exception as e:
        try: await q.answer(f"❌ {_clean_err(e)}"[:190], show_alert=True)
        except Exception: pass
        return
    if int(minutes) <= 0:
        msg = f"🔔 User <code>{tg}</code> is now unmuted."
        toast = "Unmuted"
    else:
        lbl = next((l for m, l in _MUTE_PRESETS if m == int(minutes)), f"{minutes}m")
        msg = (f"🔕 User <code>{tg}</code> muted from support for <b>{lbl}</b>.\n"
               f"They'll be told when they try to send again.")
        toast = f"Muted {lbl}"
    try: await q.answer(toast, show_alert=False)
    except Exception: pass
    try:
        await q.message.reply_text(msg, parse_mode=ParseMode.HTML)
    except Exception:
        pass



async def support_on_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Handle admin Reply/Open-user buttons on the support bot; ack the
    placeholder button on the user welcome card."""
    q = update.callback_query
    if not q:
        return
    data = q.data or ""
    if data.startswith("a:sclose:") and await is_admin(update):
        await q.answer()
        return await _close_support_ticket(update, data.split(":", 2)[2])
    if data.startswith("a:rep:") and await is_admin(update):
        try:
            target = int(data.split(":", 2)[2])
        except (ValueError, IndexError):
            try: await q.answer("Invalid ticket", show_alert=False)
            except Exception: pass
            return
        _REPLY_ROUTES[update.effective_user.id] = target
        try: await q.answer("Type your reply below 👇", show_alert=False)
        except Exception: pass
        try:
            await q.message.reply_text(
                f"↩️ Type your reply — it will be sent to user <code>{target}</code>.",
                parse_mode=ParseMode.HTML)
        except Exception: pass
        return
    if data.startswith("a:smu:") and await is_admin(update):
        parts = data.split(":")
        if len(parts) >= 4:
            return await _apply_support_mute(update, context, parts[2], int(parts[3] or 0))

    if data.startswith("a:usr:") and await is_admin(update):
        try: await q.answer(
            "Open the user on the web panel or the main bot.",
            show_alert=True)
        except Exception: pass
        return
    try: await q.answer("Just type your message below 👇", show_alert=False)
    except Exception: pass



# ---- Gift Codes -------------------------------------------------------------

async def user_gift_prompt(update: Update, context: ContextTypes.DEFAULT_TYPE):
    context.user_data["awaiting"] = "gift"
    await screen(update,
        hero("🎁 Redeem a Gift Code", "Instant reward, straight to your account")
        + "\n<i>Send your gift code below</i> — points, a free plan, or plan credit will be applied instantly."
        + "\n\n<code>example:  GRVPN-ABCD1234</code>"
        + "\n\n<i>Have a discount coupon instead?</i> Tap <b>🏷 Redeem Coupon</b>."
        + "\n\n<i>Send</i> /cancel <i>to abort.</i>",
        kb([InlineKeyboardButton("🏷 Redeem Coupon", callback_data="u:coup"),
            InlineKeyboardButton("🕓 History", callback_data="u:act")],
           nav_row(home_cb="u:home")))


async def user_coupon_prompt(update: Update, context: ContextTypes.DEFAULT_TYPE):
    context.user_data["awaiting"] = "coupon"
    await screen(update,
        hero("🏷 Redeem a Coupon", "Discount on your next top-up or plan")
        + "\n<i>Send your coupon code below.</i> Discounts land as bonus points you can spend on any plan or top-up."
        + "\n\n<code>example:  SAVE20</code>"
        + "\n\n<i>Have a gift code (GRVPN-…)?</i> Tap <b>🎁 Redeem Gift</b>."
        + "\n\n<i>Send</i> /cancel <i>to abort.</i>",
        kb([InlineKeyboardButton("🎁 Redeem Gift", callback_data="u:gift"),
            InlineKeyboardButton("🛒 Buy Account", callback_data="u:buy")],
           nav_row(home_cb="u:home")))




async def _handle_gift_redeem(update: Update, context: ContextTypes.DEFAULT_TYPE,
                              code: str, expected_kind: str = ""):
    tg = str(update.effective_user.id)
    code = (code or "").strip().upper()
    if not re.fullmatch(r"[A-Z0-9_-]{3,32}", code):
        return await update.message.reply_text(
            "❌ Invalid code format. Send a valid code or /cancel.")
    payload = {"code": code, "telegramId": tg}
    if expected_kind in ("redeem", "coupon"):
        payload["expectedKind"] = expected_kind
    try:
        res = as_dict(await agent("POST", "/gift-codes/redeem", json=payload))
    except Exception as e:
        return await update.message.reply_text(f"❌ {h(_clean_err(e))}",
                                               parse_mode=ParseMode.HTML)
    kind = (res.get("kind") or "").lower()
    reward = (res.get("rewardType") or "points").lower()
    pts = int(res.get("points") or 0)
    plan_name = (res.get("planName") or "").strip()
    pct = int(res.get("discountPercent") or 0)
    protocols = res.get("protocols") or []
    header = "🏷 <b>Coupon applied!</b>" if kind == "coupon" else "🎉 <b>Gift redeemed!</b>"
    lines = [header, f"<code>{h(code)}</code>", ""]
    if reward == "free_plan":
        lines.append(f"🎁 You got a <b>free plan</b>: <b>{h(plan_name or '—')}</b>")
        if protocols:
            lines.append(f"🔐 Protocols: <b>{h(', '.join(protocols))}</b>")
        lines.append("Open <b>📱 My subscriptions</b> to grab your connection.")
    elif reward == "plan_points":
        lines.append(f"⭐ You received <b>{pts}</b> points — enough to buy <b>{h(plan_name or 'your plan')}</b>.")
    elif reward == "plan_discount":
        lines.append(f"🏷 <b>{pct}% off</b> {h(plan_name or 'your plan')} — credited as <b>{pts}</b> bonus points.")
        lines.append("Points auto-apply on checkout.")
    else:
        lines.append(f"⭐ You received <b>{pts}</b> points.")
    if res.get("capped"):
        lines.append("<i>Note: reward was reduced — you've reached the lifetime points cap for your account.</i>")
    lines.append("")
    lines.append("Tap /start to see your updated balance.")
    await update.message.reply_text("\n".join(lines), parse_mode=ParseMode.HTML)


async def _deliver_admin_dm(context: ContextTypes.DEFAULT_TYPE,
                            target_user_id: int, admin_user_id: int,
                            src_chat_id: int, src_msg_id: int) -> None:
    """Ship an admin's message to a user, with a header + Reply-to-admin button."""
    await context.bot.send_message(
        target_user_id,
        f"📨 <b>Message from Admin</b>\n<i>The next message is from a {h(BRAND_NAME)} administrator.</i>",
        parse_mode=ParseMode.HTML,
    )
    await context.bot.copy_message(
        chat_id=target_user_id,
        from_chat_id=src_chat_id,
        message_id=src_msg_id,
    )
    _LAST_ADMIN_DM[int(target_user_id)] = int(admin_user_id)
    await context.bot.send_message(
        target_user_id,
        "You can reply directly — the admin will receive it here.",
        reply_markup=InlineKeyboardMarkup([[
            InlineKeyboardButton("✉️ Reply to admin", callback_data=f"u:radm:{admin_user_id}"),
            InlineKeyboardButton("🏠 Home", callback_data="u:home"),
        ]]),
    )


async def _relay_admin_reply(update: Update, context: ContextTypes.DEFAULT_TYPE,
                             admin_id: int) -> None:
    """Forward a user's reply to the admin who last DM'd them."""
    u = update.effective_user
    header = (
        f"↩️ <b>Reply from user</b>\n"
        f"From: {h(u.full_name)} (@{h(u.username or '')}, <code>{u.id}</code>)"
    )
    try:
        await context.bot.send_message(
            admin_id, header, parse_mode=ParseMode.HTML,
            reply_markup=InlineKeyboardMarkup([[
                InlineKeyboardButton("↩️ Reply again", callback_data=f"a:dm:{u.id}"),
                InlineKeyboardButton("✅ Close ticket", callback_data=f"a:sclose:{u.id}"),
            ]]),
        )
        await context.bot.copy_message(
            chat_id=admin_id,
            from_chat_id=update.message.chat_id,
            message_id=update.message.message_id,
        )
        await update.message.reply_text("✅ Reply delivered to admin.")
    except Exception as e:
        await update.message.reply_text(f"❌ {h(_clean_err(e))}")


_SUPPORT_MODE_CACHE: tuple[float, dict] = (0.0, {})


async def _support_reply_mode() -> dict:
    """Cached support reply configuration from the panel."""
    global _SUPPORT_MODE_CACHE
    ts, val = _SUPPORT_MODE_CACHE
    now = time.time()
    if val and (now - ts) < 30:
        return val
    try:
        val = as_dict(await agent("GET", "/bot/support-mode")) or {}
    except Exception:
        val = {}
    _SUPPORT_MODE_CACHE = (now, val)
    return val


async def _relay_support(update: Update, context: ContextTypes.DEFAULT_TYPE,
                         text: str = "", *, media: bool = False):
    """Save a user's support message and best-effort notify admins.

    The admin panel is the source of truth for support tickets. Telegram admin
    notifications are only a convenience: if the dedicated support bot cannot
    DM an admin yet, the user's message must still be accepted and visible in
    the panel instead of showing "no admin reachable".
    """
    u = update.effective_user
    # Spam guard — admin can mute a user for N minutes after replying.
    from datetime import datetime, timezone
    try:

        mute = as_dict(await agent("GET", f"/support/mute/{u.id}")).get("mute") or {}
    except Exception:
        mute = {}
    if mute.get("until"):
        try:
            until = datetime.fromisoformat(str(mute["until"]).replace("Z", "+00:00"))
            if until > datetime.now(timezone.utc):
                left = until - datetime.now(timezone.utc)
                mins = max(1, int(left.total_seconds() // 60))
                hrs, rem = divmod(mins, 60)
                pretty = (f"{hrs}h {rem}m" if hrs else f"{rem}m")
                reason = (mute.get("reason") or "").strip()
                msg = (f"🔕 You're temporarily muted from support.\n"
                       f"Try again in <b>{pretty}</b>.")
                if reason:
                    msg += f"\nReason: <i>{h(reason)}</i>"
                await update.message.reply_text(msg, parse_mode=ParseMode.HTML)
                return
        except Exception:
            pass
    persisted = False
    saved = {}
    persist_error = ""


    # Persist first so the ticket always appears in the admin support panel,
    # even if no admin has opened the same Telegram bot for live notifications.
    try:
        m = update.message
        media_type = ""
        file_id = ""
        if m:
            if m.photo:            media_type, file_id = "photo",     m.photo[-1].file_id
            elif m.video:          media_type, file_id = "video",     m.video.file_id
            elif m.animation:      media_type, file_id = "animation", m.animation.file_id
            elif m.document:       media_type, file_id = "document",  m.document.file_id
            elif m.audio:          media_type, file_id = "audio",     m.audio.file_id
            elif m.voice:          media_type, file_id = "voice",     m.voice.file_id
            elif m.sticker:        media_type, file_id = "sticker",   m.sticker.file_id
        caption = ((m.caption or "") if m else "").strip()
        saved = as_dict(await agent("POST", "/support/append", json={
            "telegramId": str(u.id),
            "sender": "user",
            "requireOpen": True,
            "text": text or "",
            "source": "bot",
            "mediaType": media_type,
            "fileId": file_id,
            "caption": caption,
            "bot": context.application.bot_data.get("role", "main"),
            "userName": (u.full_name or u.username or "")[:120],
        }))
        if saved.get("reason") == "closed":
            return await update.message.reply_text("🎫 This ticket is closed. Open a new ticket in Support to send a message.")
        persisted = bool(saved.get("ok"))
    except Exception as e:
        persist_error = _clean_err(e)
        log.warning("support persist failed: %s", e)

    header = (
        f"📩 <b>Support</b> · from {h(u.full_name)} "
        f"(@{h(u.username or '')}, <code>{u.id}</code>)"
    )
    if not media and text:
        header += f"\n\n{h(text)}"
    delivered = 0
    failed = []
    reply_kb = InlineKeyboardMarkup([[
        InlineKeyboardButton("↩️ Reply", callback_data=f"a:rep:{u.id}"),
        InlineKeyboardButton("✅ Close ticket", callback_data=f"a:sclose:{u.id}"),
    ]])
    for aid_str in await _admin_chat_ids():
        try:
            aid = int(aid_str)
        except ValueError:
            continue
        try:
            await context.bot.send_message(
                aid, header, parse_mode=ParseMode.HTML,
                reply_markup=reply_kb if not media else None)
            if media:
                await context.bot.copy_message(
                    chat_id=aid,
                    from_chat_id=update.message.chat_id,
                    message_id=update.message.message_id,
                    reply_markup=reply_kb)
            delivered += 1
        except Exception as e:
            failed.append(aid_str)
            log.warning("support relay to %s failed: %s", aid, e)
    if persisted and failed and saved.get("id") and context.application.bot_data.get("role") == "support":
        try:
            await agent("POST", f"/bot/support/message/{saved['id']}/notify", json={"recipients": failed})
        except Exception as e:
            log.warning("support notification fallback failed: %s", e)
    if not persisted and not delivered:
        await update.message.reply_text(
            f"❌ Could not save your message. Please try again. {h(persist_error)}",
            parse_mode=ParseMode.HTML)
        return

    # Reply behaviour is admin-configurable:
    #   none  -> stay silent
    #   human -> stay silent so the admin's answer reads like a real person
    #   bot   -> automated acknowledgement with an ETA, admin reply follows
    mode = await _support_reply_mode()
    kind = str(mode.get("replyMode") or "human").lower()
    if kind == "bot":
        eta = mode.get("expectedReplyMinutes")
        try:
            eta = max(1, int(eta))
        except Exception:
            eta = 15
        ack = (mode.get("botAckText") or "").strip()
        if not ack:
            ack = ("✅ <b>Message received.</b>\n"
                   f"Your ticket is with our team — typical reply time is about "
                   f"<b>{eta} min</b>. You'll get the answer right here.")
        await update.message.reply_text(ack, parse_mode=ParseMode.HTML)
    elif kind not in ("none", "silent"):
        # "human": one short, human-sounding line, only once per conversation.
        if not context.user_data.get("support_ack_sent"):
            context.user_data["support_ack_sent"] = True
            manual = (mode.get("manualReplyText") or "").strip()
            if manual:
                await update.message.reply_text(manual, parse_mode=ParseMode.HTML)


async def _ticket_is_open(telegram_id: int) -> bool:
    try:
        state = as_dict(await agent("GET", f"/bot/support/ticket/{telegram_id}"))
        return bool(state.get("open"))
    except Exception as exc:
        log.warning("Could not check support ticket: %s", _clean_err(exc))
        return False


async def _close_support_ticket(update: Update, telegram_id: str):
    if not re.fullmatch(r"[0-9]{1,20}", telegram_id):
        return await screen(update, "⚠️ Invalid support ticket.")
    await agent("POST", f"/admin/support/thread/{telegram_id}/close")
    await screen(update, "✅ Support ticket closed.")


async def _maybe_user_support_chat(update: Update, context: ContextTypes.DEFAULT_TYPE) -> bool:
    msg, user = update.message, update.effective_user
    chat = update.effective_chat
    if not msg or not user or not chat or chat.type != "private":
        return False
    if not await _ticket_is_open(user.id):
        return False
    text = (msg.text or msg.caption or "").strip()
    media = bool(msg.photo or msg.document or msg.video or msg.voice or msg.audio or msg.animation or msg.sticker)
    await _relay_support(update, context, text=text, media=media)
    return True


# ============================================================================
#                              ADMIN PANEL
# ============================================================================
def admin_home_kb() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([
        [InlineKeyboardButton("💳 Payments", callback_data="a:pay"),
         InlineKeyboardButton("🛍 Purchased accounts", callback_data="a:pb:0")],
        [InlineKeyboardButton("🔎 Find a customer or subscription", callback_data="a:find")],
        [InlineKeyboardButton("👥 Customers", callback_data="a:users:0"),
         InlineKeyboardButton("📱 All subscriptions", callback_data="a:accs:0")],
        [InlineKeyboardButton("➕ New subscription", callback_data="a:new"),
         InlineKeyboardButton("📢 Broadcast", callback_data="a:bcast")],
        [InlineKeyboardButton("🟢 Live connections", callback_data="a:live"),
         InlineKeyboardButton("📊 Usage history", callback_data="a:usage:24h")],
        [InlineKeyboardButton("📈 Dashboard", callback_data="a:dash"),
         InlineKeyboardButton("⚙️ Server tools", callback_data="a:srv")],
        [InlineKeyboardButton("🏠 Customer menu", callback_data="u:home")],
    ])


async def admin_home(update: Update, context: ContextTypes.DEFAULT_TYPE):
    context.user_data.pop("awaiting", None)
    context.user_data.pop("adm_await", None)
    await screen(update, hero("Admin console", "Review payments, find a customer, or manage a subscription.")
                 + "\nSearch from anywhere with <code>/find name</code>.",
                 admin_home_kb())


async def admin_dash(update: Update, context: ContextTypes.DEFAULT_TYPE):
    async def _safe(m, p):
        try: return await agent(m, p)
        except Exception: return None
    s, st, tr, users, live, day, week, month = await asyncio.gather(
        _safe("GET", "/bot/admin/stats"),
        _safe("GET", "/system/status"),
        _safe("GET", "/system/totals"),
        _safe("GET", "/users"),
        _safe("GET", "/bot/admin/live"),
        _safe("GET", "/system/traffic?range=24h"),
        _safe("GET", "/system/traffic?range=7d"),
        _safe("GET", "/system/traffic?range=30d"),
    )
    s = as_dict(s); st = as_dict(st); tr = as_dict(tr)
    users = as_list(users)
    live = [v for v in as_list(live) if isinstance(v, dict)]

    def _sum(buckets):
        buckets = [b for b in as_list(buckets) if isinstance(b, dict)]
        rx = sum(int(b.get("rxBytes") or 0) for b in buckets)
        tx = sum(int(b.get("txBytes") or 0) for b in buckets)
        xr = sum(int(b.get("xrayRxBytes") or 0) + int(b.get("xrayTxBytes") or 0) for b in buckets)
        ss = sum(int(b.get("sshRxBytes") or 0)  + int(b.get("sshTxBytes") or 0)  for b in buckets)
        return rx, tx, xr, ss
    d_rx, d_tx, d_xr, d_ss = _sum(day)
    w_rx, w_tx, w_xr, w_ss = _sum(week)
    m_rx, m_tx, m_xr, m_ss = _sum(month)

    protos: Dict[str, int] = {}
    try:
        accts = await agent("GET", "/bot/admin/accounts?search=&limit=500")
        if isinstance(accts, list):
            for a in accts:
                if isinstance(a, dict) and a.get("protocol"):
                    protos[a["protocol"]] = protos.get(a["protocol"], 0) + 1
    except Exception:
        pass

    services = as_dict(st.get("services"))
    if not services and isinstance(st.get("services"), list):
        services = {x.get("name"): x.get("running") for x in st["services"] if isinstance(x, dict)}
    def svc_dot(name):
        v = services.get(name) if services else None
        return "🟢" if v else ("🔴" if v is False else "⚪")

    def _n(k, default=0):
        try: return float(st.get(k) or default)
        except Exception: return default
    cpu = _n("cpuPercent"); mem_pct = _n("memoryPercent"); disk_pct = _n("diskPercent")
    mem_u = int(st.get("memoryUsedMb") or 0); mem_t = int(st.get("memoryTotalMb") or 0)
    disk_u = float(st.get("diskUsedGb") or 0); disk_t = float(st.get("diskTotalGb") or 0)
    up_sec = int(st.get("uptimeSeconds") or 0)
    def _bar(p):
        p = max(0, min(100, int(p))); f = round(p/10)
        return "▰"*f + "▱"*(10-f)
    def _uptime(s):
        d, r = divmod(s, 86400); hh, r = divmod(r, 3600); mm, _ = divmod(r, 60)
        return f"{d}d {hh}h" if d else (f"{hh}h {mm}m" if hh else f"{mm}m")

    proto_line = " · ".join(f"{PROTO_LABEL.get(k,k.upper())} <b>{v}</b>" for k, v in sorted(protos.items())) or "—"

    lines = [
        "📊 <b>Admin Dashboard</b>",
        "<i>Server-wide overview</i>",
        "",
        "<b>👥 Users &amp; Accounts</b>",
        f"├ Users        <b>{len(users)}</b>  ·  🟢 Online <b>{s.get('onlineNow', len(live))}</b>",
        f"├ Accounts     <b>{s.get('total',0)}</b> total · ✅ <b>{s.get('active',0)}</b> · 🔒 <b>{s.get('locked',0)}</b>",
        f"└ Protocols    {proto_line}",
        "",
        "<b>📈 Traffic</b>",
        f"├ Today   ↓<b>{fmt_bytes(d_rx)}</b>  ↑<b>{fmt_bytes(d_tx)}</b>  ≡ <b>{fmt_bytes(d_rx+d_tx)}</b>",
        f"├ Week    ↓<b>{fmt_bytes(w_rx)}</b>  ↑<b>{fmt_bytes(w_tx)}</b>  ≡ <b>{fmt_bytes(w_rx+w_tx)}</b>",
        f"├ Month   ↓<b>{fmt_bytes(m_rx)}</b>  ↑<b>{fmt_bytes(m_tx)}</b>  ≡ <b>{fmt_bytes(m_rx+m_tx)}</b>",
        f"└ Total   ↓<b>{fmt_bytes(tr.get('rxBytes'))}</b>  ↑<b>{fmt_bytes(tr.get('txBytes'))}</b>  ≡ <b>{fmt_bytes(tr.get('totalBytes'))}</b>",
        "",
        "<b>🧩 By service (today)</b>",
        f"├ 🛰 Xray   <b>{fmt_bytes(d_xr)}</b>",
        f"└ 🔐 SSH    <b>{fmt_bytes(d_ss)}</b>",
    ]
    if st.get("cpuPercent") is not None or st.get("memoryPercent") is not None:
        lines += [
            "",
            "<b>🖥 VPS usage</b>",
            f"├ CPU   <code>{_bar(cpu)}</code> <b>{cpu:.0f}%</b>",
            f"├ RAM   <code>{_bar(mem_pct)}</code> <b>{mem_pct:.0f}%</b>  <i>({mem_u}/{mem_t} MB)</i>",
            f"├ Disk  <code>{_bar(disk_pct)}</code> <b>{disk_pct:.0f}%</b>  <i>({disk_u:.1f}/{disk_t:.1f} GB)</i>",
            f"└ Up    <b>{_uptime(up_sec)}</b>  ·  <code>{h(str(st.get('hostname') or ''))}</code>",
        ]
    lines += [
        "",
        "<b>⚙️ Services</b>",
        f"└ {svc_dot('xray')} xray · {svc_dot('nginx')} nginx · {svc_dot('ssh')} ssh · {svc_dot('autoscript-agent')} agent · {svc_dot('autoscript-bot')} bot",
    ]

    controls = kb(
        [InlineKeyboardButton("📈 Usage logs", callback_data="a:usage:24h"),
         InlineKeyboardButton("🔥 Live", callback_data="a:live")],
        [InlineKeyboardButton("👥 Users", callback_data="a:users:0"),
         InlineKeyboardButton("📦 Accounts", callback_data="a:accs:0")],
        nav_row(home_cb="a:home", refresh_cb="a:dash"),
    )
    await screen(update, "\n".join(lines), controls)


# ---- Live -------------------------------------------------------------------
async def admin_live(update: Update, context: ContextTypes.DEFAULT_TYPE):
    live = [v for v in as_list(await agent("GET", "/bot/admin/live")) if isinstance(v, dict)]
    if not live:
        return await screen(update, "🔥 <b>Live sessions</b>\n\nNo one is streaming.",
                            kb(nav_row(home_cb="a:home", refresh_cb="a:live")))
    lines = ["🔥 <b>Live sessions</b>"]
    for v in live[:25]:
        lines.append(
            f"<code>{h(v.get('username',''))}</code> · {PROTO_LABEL.get(v.get('protocol',''), (v.get('protocol') or '').upper())} · "
            f"↓{fmt_bps(v.get('downBps'))} ↑{fmt_bps(v.get('upBps'))}")
    await screen(update, "\n".join(lines),
                 kb(nav_row(home_cb="a:home", refresh_cb="a:live")))


# ---- Usage logs (server + per-account) --------------------------------------
_USAGE_RANGES = [
    ("24h",  "Daily",   "📅 Today · last 24 hours"),
    ("7d",   "Weekly",  "🗓 This week · last 7 days"),
    ("30d",  "Monthly", "📆 This month · last 30 days"),
]


def _usage_range_kb(current: str, base: str) -> List[List[InlineKeyboardButton]]:
    row: List[InlineKeyboardButton] = []
    for code, label, _ in _USAGE_RANGES:
        mark = "•" if code == current else " "
        row.append(InlineKeyboardButton(f"{mark}{label}{mark}", callback_data=f"{base}:{code}"))
    return [row]


def _bucket_label(iso_ts: str, range_code: str) -> str:
    try:
        dt = datetime.fromisoformat(iso_ts.replace("Z", "+00:00"))
    except Exception:
        return iso_ts[:16]
    if range_code == "24h":  return dt.strftime("%H:00")
    if range_code == "7d":   return dt.strftime("%a %H:%M")
    return dt.strftime("%b %d")


async def admin_usage(update: Update, context: ContextTypes.DEFAULT_TYPE, range_code: str = "24h"):
    if range_code not in [c for c, _, _ in _USAGE_RANGES]:
        range_code = "24h"
    caption = next((c for code, _, c in _USAGE_RANGES if code == range_code), "")
    try:
        buckets = as_list(await agent("GET", f"/system/traffic?range={range_code}"))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="a:home", refresh_cb=f"a:usage:{range_code}")))
    buckets = [b for b in buckets if isinstance(b, dict)]

    rx_tot = sum(int(b.get("rxBytes") or 0) for b in buckets)
    tx_tot = sum(int(b.get("txBytes") or 0) for b in buckets)
    xr_tot = sum(int(b.get("xrayRxBytes") or 0) + int(b.get("xrayTxBytes") or 0) for b in buckets)
    ss_tot = sum(int(b.get("sshRxBytes") or 0)  + int(b.get("sshTxBytes") or 0)  for b in buckets)
    total = rx_tot + tx_tot

    lines = [
        f"📈 <b>Usage logs</b>",
        f"<i>{caption} · server-wide</i>",
        "",
        "<b>Totals</b>",
        f"├ ↓ Download   <b>{fmt_bytes(rx_tot)}</b>",
        f"├ ↑ Upload     <b>{fmt_bytes(tx_tot)}</b>",
        f"└ ≡ Combined   <b>{fmt_bytes(total)}</b>",
        "",
        "<b>By service</b>",
        f"├ 🛰 Xray   <b>{fmt_bytes(xr_tot)}</b>",
        f"└ 🔐 SSH    <b>{fmt_bytes(ss_tot)}</b>",
    ]

    # Top buckets table
    top = sorted(buckets, key=lambda b: int(b.get("rxBytes") or 0) + int(b.get("txBytes") or 0), reverse=True)[:5]
    if top and total:
        lines += ["", "<b>Top periods</b>"]
        for j, b in enumerate(top):
            v = int(b.get("rxBytes") or 0) + int(b.get("txBytes") or 0)
            tick = "└" if j == len(top) - 1 else "├"
            lines.append(f"{tick} <code>{h(_bucket_label(b.get('t',''), range_code)):>10}</code>  <b>{fmt_bytes(v)}</b>")

    rows = _usage_range_kb(range_code, "a:usage")
    rows.append(nav_row(home_cb="a:home", refresh_cb=f"a:usage:{range_code}"))
    await screen(update, "\n".join(lines), InlineKeyboardMarkup(rows))


async def admin_account_usage(update: Update, context: ContextTypes.DEFAULT_TYPE, aid: str, range_code: str = "30d"):
    a = await _fetch_account(aid)
    if not a:
        return await screen(update, "Account not found.", kb(nav_row(home_cb="a:home", back_cb="a:accs:0")))
    try:
        tr = as_dict(await agent("GET", f"/accounts/{aid}/traffic"))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="a:home", back_cb=f"a:acc:{aid}")))

    daily = [d for d in as_list(tr.get("daily")) if isinstance(d, dict)]

    quota_gb = int(a.get("quotaGb") or 0)
    used = int(a.get("usedBytes") or 0)
    quota_bytes = quota_gb * 1024 ** 3
    pct = (used / quota_bytes * 100) if quota_bytes else 0
    quota_line = f"{fmt_bytes(used)} / {'Unlimited' if not quota_gb else str(quota_gb)+' GB'}"
    if quota_bytes:
        quota_line += f"  ({pct:.0f}%)"

    proto = PROTO_LABEL.get(a.get("protocol",""), (a.get("protocol") or "").upper())
    lines = [
        f"📈 <b>Usage · {h(a.get('username',''))}</b>",
        f"<i>{proto} · account log</i>",
        "",
        "<b>Quota</b>",
        f"└ 📦 {quota_line}",
        "",
        "<b>Rolling totals</b>",
        f"├ Today       <b>{fmt_bytes(tr.get('today'))}</b>",
        f"├ This week   <b>{fmt_bytes(tr.get('week'))}</b>",
        f"└ This month  <b>{fmt_bytes(tr.get('month'))}</b>",
    ]

    if range_code == "7d":
        last7 = daily[-7:]
        s_rx = sum(int(r.get("rxBytes") or 0) for r in last7)
        s_tx = sum(int(r.get("txBytes") or 0) for r in last7)
        lines += ["", "<b>Last 7 days</b>",
                  f"├ ↓ <b>{fmt_bytes(s_rx)}</b>  ↑ <b>{fmt_bytes(s_tx)}</b>",
                  f"└ ≡ <b>{fmt_bytes(s_rx + s_tx)}</b>", ""]
        for j, r in enumerate(last7):
            tick = "└" if j == len(last7) - 1 else "├"
            lines.append(f"{tick} <code>{h(r.get('day','')):>10}</code>  ↓{fmt_bytes(r.get('rxBytes'))}  ↑{fmt_bytes(r.get('txBytes'))}")
    elif range_code == "30d":
        s_rx = sum(int(r.get("rxBytes") or 0) for r in daily)
        s_tx = sum(int(r.get("txBytes") or 0) for r in daily)
        lines += ["", "<b>Last 30 days</b>",
                  f"├ ↓ <b>{fmt_bytes(s_rx)}</b>  ↑ <b>{fmt_bytes(s_tx)}</b>",
                  f"└ ≡ <b>{fmt_bytes(s_rx + s_tx)}</b>"]
        top = sorted(daily, key=lambda r: int(r.get("totalBytes") or (int(r.get("rxBytes") or 0)+int(r.get("txBytes") or 0))), reverse=True)[:5]
        if top:
            lines += ["", "<b>Top days</b>"]
            for j, r in enumerate(top):
                tick = "└" if j == len(top) - 1 else "├"
                v = int(r.get("totalBytes") or (int(r.get("rxBytes") or 0)+int(r.get("txBytes") or 0)))
                lines.append(f"{tick} <code>{h(r.get('day','')):>10}</code>  <b>{fmt_bytes(v)}</b>")
    else:  # 24h
        lines += ["", "<b>Today</b>",
                  f"└ <b>{fmt_bytes(tr.get('today'))}</b>"]

    rows = _usage_range_kb(range_code, f"a:ausg:{aid}")
    rows.append(nav_row(home_cb="a:home", back_cb=f"a:acc:{aid}", refresh_cb=f"a:ausg:{aid}:{range_code}"))
    await screen(update, "\n".join(lines), InlineKeyboardMarkup(rows))


# ---- Users (paginated) ------------------------------------------------------
async def admin_users(update: Update, context: ContextTypes.DEFAULT_TYPE, page: int = 0):
    try:
        users = as_list(await agent("GET", "/users"))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))
    users = [u for u in (users or []) if isinstance(u, dict)]
    per = 8
    pages = max(1, (len(users) + per - 1) // per)
    page = max(0, min(page, pages - 1))
    slice_ = users[page*per:(page+1)*per]
    rows: List[List[InlineKeyboardButton]] = []
    for u in slice_:
        name = (u.get("telegramName") or "").strip()
        username = name[1:] if name.startswith("@") else ""
        is_username = bool(re.match(r"^[A-Za-z0-9_]{4,32}$", username))
        label_name = f"@{username}" if is_username else (name or str(u.get("telegramId") or "user"))
        pts = u.get("points", 0)
        row = [InlineKeyboardButton(
            f"👤 {label_name} · ⭐{pts}", callback_data=f"a:usr:{u['telegramId']}")]
        if is_username:
            row.append(InlineKeyboardButton("🔗", url=f"https://t.me/{username}"))
        rows.append(row)
    pager = []
    if pages > 1:
        pager = [
            InlineKeyboardButton("‹", callback_data=f"a:users:{page-1}") if page > 0 else InlineKeyboardButton(" ", callback_data="a:noop"),
            InlineKeyboardButton(f"{page+1}/{pages}", callback_data="a:noop"),
            InlineKeyboardButton("›", callback_data=f"a:users:{page+1}") if page < pages-1 else InlineKeyboardButton(" ", callback_data="a:noop"),
        ]
    if pager: rows.append(pager)
    rows.append(nav_row(home_cb="a:home", refresh_cb=f"a:users:{page}"))
    await screen(update, f"👥 <b>Users</b> · {len(users)} total",
                 InlineKeyboardMarkup(rows))


_ACTION_EMOJI = {
    "login": "🔐", "logout": "🚪", "auth": "🔐",
    "create": "✨", "new": "✨", "add": "➕",
    "delete": "🗑", "remove": "🗑",
    "extend": "⏱", "renew": "🔁",
    "lock": "🔒", "unlock": "🔓", "suspend": "🚫",
    "reset": "♻️", "resetTraffic": "♻️", "trialReset": "🎁",
    "points": "⭐", "referral": "🤝", "topup": "💳", "top-up": "💳",
    "pay": "💰", "payment": "💰", "purchase": "🛒", "buy": "🛒",
    "sub": "📦", "subscription": "📦", "plan": "📋",
    "broadcast": "📢", "notify": "🔔", "dm": "✉️",
    "backup": "💾", "restore": "♻️",
    "torrent": "🌊", "unlock-sites": "🌍", "unlockSites": "🌍",
    "warp": "🛡", "route": "🛣", "outbound": "🛰",
    "trial": "🎁", "gift": "🎁",
    "config": "⚙️", "settings": "⚙️", "update": "🔧", "patch": "🔧",
    "error": "❌", "fail": "❌", "warn": "⚠️",
    "start": "▶️", "stop": "⏹", "restart": "🔄",
}


def _emoji_for(action: str, message: str = "") -> str:
    """Pick a friendly emoji for a log line."""
    text = f"{action} {message}".lower()
    for key, emo in _ACTION_EMOJI.items():
        if key in text:
            return emo
    return "•"


def _fmt_ts(ts: str) -> str:
    return (ts or "")[:16].replace("T", " ")


_STATUS_EMOJI = {"active": "🟢", "locked": "🔒", "suspended": "⏸", "expired": "⌛"}


async def admin_user_detail(update: Update, context: ContextTypes.DEFAULT_TYPE, tg_id: str):
    try:
        account_rows, activity = await asyncio.gather(
            agent("GET", f"/bot/accounts/{tg_id}"),
            agent("GET", f"/bot/admin/users/{tg_id}/activity", params={"limit": 15}),
        )
        accts = [account for account in as_list(account_rows) if isinstance(account, dict)]
        act = as_dict(activity)
        prof = as_dict(act.get("profile"))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home", back_cb="a:users:0")))
    if not prof:
        return await screen(update, "🚫 User not found.", kb(nav_row(home_cb="a:home", back_cb="a:users:0")))

    name = (prof.get("telegram_name") or "").strip()
    username = name[1:] if name.startswith("@") else ""
    is_username = bool(re.match(r"^[A-Za-z0-9_]{4,32}$", username))
    display = f"@{username}" if is_username else (name or tg_id)

    joined = _fmt_ts(prof.get("joined_at") or "")
    first_buy = _fmt_ts(prof.get("first_purchase_at") or "")
    trial_used = _fmt_ts(prof.get("trial_used_at") or "")

    trial_line = "🎁 Trial: " + (f"✅ used <i>{trial_used}</i>" if trial_used else "🆕 available")
    if prof.get("trial_reset_allowed"):
        trial_line += " · ♻️ reset allowed"

    lines = [
        f"👤 <b>{h(display)}</b>",
        f"🆔 <code>{h(tg_id)}</code>"
        + (f"  ·  <a href=\"https://t.me/{username}\">t.me/{h(username)}</a>" if is_username else ""),
        f"🤝 Ref: <code>{h(prof.get('referral_code') or '—')}</code> · Referrals <b>{h(act.get('referredCount', 0))}</b>"
        + (f" · via <code>{h(prof.get('referred_by'))}</code>" if prof.get("referred_by") else ""),
        f"⭐ Points: <b>{h(prof.get('points', 0))}</b>",
        trial_line,
        f"📦 Accounts: <b>{len(accts or [])}</b>"
        + (f" · 📅 Joined {joined}" if joined else "")
        + (f" · 🛒 First buy {first_buy}" if first_buy else ""),
    ]

    if accts:
        lines += ["", "<b>📦 Accounts</b>"]
        for a in accts[:6]:
            st = a.get("status", "?")
            dot = _STATUS_EMOJI.get(st, "⚪")
            proto = PROTO_LABEL.get(a.get("protocol", ""), (a.get("protocol") or "").upper())
            lines.append(
                f"{dot} <code>{h(a.get('username',''))}</code> · {proto} · {h(st)}"
            )
        if len(accts) > 6:
            lines.append(f"…and {len(accts) - 6} more")

    # ---- Aggregated usage across every account this user owns ---------------
    if accts:
        async def _tr(aid):
            try: return as_dict(await agent("GET", f"/accounts/{aid}/traffic"))
            except Exception: return {}
        trs = await asyncio.gather(*[_tr(a.get("id")) for a in accts if a.get("id")])
        def _hour_sum(t: dict) -> int:
            return sum(int(b.get("rxBytes") or 0) + int(b.get("txBytes") or 0)
                       for b in (t.get("fine") or []))
        def _yesterday_sum(t: dict) -> int:
            from datetime import date, timedelta as _td
            y = (date.today() - _td(days=1)).isoformat()
            for d in (t.get("daily") or []):
                if d.get("day") == y:
                    return int(d.get("totalBytes") or 0)
            return 0
        def _last_week_sum(t: dict) -> int:
            from datetime import date, timedelta as _td
            today = date.today()
            monday = today - _td(days=today.weekday())
            prev_mon = monday - _td(days=7)
            tot = 0
            for d in (t.get("daily") or []):
                day = d.get("day") or ""
                if prev_mon.isoformat() <= day < monday.isoformat():
                    tot += int(d.get("totalBytes") or 0)
            return tot
        u_hour  = sum(_hour_sum(t) for t in trs)
        u_today = sum(int(t.get("today") or 0) for t in trs)
        u_yest  = sum(_yesterday_sum(t) for t in trs)
        u_week  = sum(int(t.get("week")  or 0) for t in trs)
        u_lwk   = sum(_last_week_sum(t) for t in trs)
        u_mon   = sum(int(t.get("month") or 0) for t in trs)
        u_total = sum(int(a.get("usedBytes") or 0) for a in accts)
        lines += [
            "",
            "<b>📈 Usage</b>",
            f"├ ⏱ Last hour   <b>{fmt_bytes(u_hour)}</b>",
            f"├ 📅 Today       <b>{fmt_bytes(u_today)}</b>",
            f"├ 🌙 Yesterday   <b>{fmt_bytes(u_yest)}</b>",
            f"├ 🗓 This week   <b>{fmt_bytes(u_week)}</b>",
            f"├ 📊 Last week   <b>{fmt_bytes(u_lwk)}</b>",
            f"├ 📆 This month  <b>{fmt_bytes(u_mon)}</b>",
            f"└ Σ Lifetime    <b>{fmt_bytes(u_total)}</b>",
        ]

    # ---- Purchases / Top-ups -----------------------------------------------
    pays = (act or {}).get("payments") or []
    if pays:
        approved = [p for p in pays if (p.get("status") or "").lower() == "approved"]
        spent_cents = sum(int(p.get("amount_cents") or 0) for p in approved)
        spent_pts = sum(int(p.get("paid_with_points") or 0) for p in approved)
        lines += [
            "",
            f"<b>🛒 Purchases</b> · {len(pays)} total · "
            f"paid <b>${spent_cents/100:.2f}</b>"
            + (f" + ⭐<b>{spent_pts}</b>" if spent_pts else ""),
        ]
        for p in pays[:6]:
            st = (p.get("status") or "").lower()
            emo = {"approved": "✅", "pending": "⏳", "rejected": "❌"}.get(st, "•")
            amt = int(p.get("amount_cents") or 0)
            pts_used = int(p.get("paid_with_points") or 0)
            price = f"${amt/100:.2f}" if amt else (f"⭐{pts_used}" if pts_used else "—")
            proto = (p.get("custom_protocol") or "").upper() or "—"
            plan = h(str(p.get("plan_id") or ""))[:14]
            lines.append(
                f"{emo} {_fmt_ts(p.get('created_at'))} · <b>{price}</b> · "
                f"{proto} · <i>{plan}</i>"
            )
        if len(pays) > 6:
            lines.append(f"…and {len(pays) - 6} more")

    pts = (act or {}).get("points") or []
    if pts:
        lines += ["", "<b>⭐ Points history</b>"]
        for p in pts[:6]:
            amt = int(p.get("points", 0))
            sign = "🟢 +" if amt >= 0 else "🔴 "
            reason = str(p.get("reason") or "")
            emo = "🤝" if "refer" in reason.lower() else ("💳" if "top" in reason.lower() else "⭐")
            lines.append(
                f"{emo} {_fmt_ts(p.get('ts'))} · <b>{sign}{amt}</b> · {h(reason) or '—'}"
            )

    logs = (act or {}).get("logs") or []
    if logs:
        lines += ["", "<b>📜 Recent activity</b>"]
        for lg in logs[:10]:
            action = str(lg.get("action") or "")
            msg = (lg.get("message") or action or "")[:90]
            level = (lg.get("level") or "info").lower()
            emo = "❌" if level == "error" else ("⚠️" if level == "warn" else _emoji_for(action, msg))
            actor = lg.get("actor") or "system"
            lines.append(
                f"{emo} {_fmt_ts(lg.get('ts'))} · <i>{h(str(actor))}</i> · {h(msg)}"
            )
    elif not pays and not pts:
        lines += ["", "<i>📭 No recent activity yet.</i>"]

    rows = []
    if is_username:
        rows.append([InlineKeyboardButton(f"🔗 Open @{username}", url=f"https://t.me/{username}")])
    rows += [
        [InlineKeyboardButton("➕ New subscription", callback_data=f"a:new:u:{tg_id}")],
        [InlineKeyboardButton("⭐ +100 pts", callback_data=f"a:pts:{tg_id}:100"),
         InlineKeyboardButton("⭐ −100 pts", callback_data=f"a:pts:{tg_id}:-100")],
        [InlineKeyboardButton("♻️ Reset trial", callback_data=f"a:rtr:{tg_id}"),
         InlineKeyboardButton("✉️ DM user", callback_data=f"a:dm:{tg_id}")],
    ]
    rows.append(nav_row(home_cb="a:home", back_cb="a:users:0", refresh_cb=f"a:usr:{tg_id}"))
    await screen(update, "\n".join(lines), InlineKeyboardMarkup(rows))




async def admin_user_points(update: Update, context: ContextTypes.DEFAULT_TYPE, tg_id: str, delta: int):
    try:
        users = [x for x in as_list(await agent("GET", "/users")) if isinstance(x, dict)]
        u = next((x for x in users if str(x.get("telegramId")) == str(tg_id)), None)
        cur = int(u.get("points", 0)) if u else 0
        new = max(0, cur + delta)
        await agent("PATCH", f"/users/{tg_id}/points", json={"points": new})
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))
    await admin_user_detail(update, context, tg_id)


async def admin_user_reset_trial(update: Update, context: ContextTypes.DEFAULT_TYPE, tg_id: str):
    try:
        await agent("POST", f"/users/{tg_id}/reset-trial")
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))
    await admin_user_detail(update, context, tg_id)


async def admin_user_dm(update: Update, context: ContextTypes.DEFAULT_TYPE, tg_id: str):
    context.user_data["adm_await"] = f"dm:{tg_id}"
    await screen(update,
        f"✉️ <b>Direct message → </b><code>{h(tg_id)}</code>\n"
        f"Send your message now — <b>text, photo, video, audio, voice, animation, "
        f"or document</b>. Captions and HTML formatting are supported.\n"
        f"Send /cancel to abort.",
        kb(nav_row(home_cb="a:home", back_cb=f"a:usr:{tg_id}")))


# ---- Accounts (paginated) ---------------------------------------------------
async def admin_accounts(update: Update, context: ContextTypes.DEFAULT_TYPE, page: int = 0, flt: str = "all"):
    if flt == "paid":
        return await admin_purchased_accounts(update, page)
    try:
        accts = [a for a in as_list(await agent("GET", "/bot/admin/accounts?search=&limit=200")) if isinstance(a, dict)]
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))
    flt = (flt or "all").lower()
    if flt == "trial":
        accts = [a for a in accts if a.get("isTrial") or (a.get("status") or "").lower() == "trial"]
    elif flt == "regular":
        accts = [a for a in accts if not (a.get("isTrial") or (a.get("status") or "").lower() == "trial")]
    per = 8
    pages = max(1, (len(accts) + per - 1) // per)
    page = max(0, min(page, pages - 1))
    slice_ = accts[page*per:(page+1)*per]
    rows = [[InlineKeyboardButton(
        f"{'🟢' if a.get('online') else '⚪'} {a.get('username','')} · "
        f"{PROTO_LABEL.get(a.get('protocol',''), (a.get('protocol') or '').upper())} · "
        f"{'🎁 trial' if (a.get('isTrial') or (a.get('status') or '').lower()=='trial') else a.get('status','?')}",
        callback_data=f"a:acc:{a.get('id')}")] for a in slice_ if a.get("id")]
    def _bt(label, val): 
        mark = "•" if flt == val else " "
        return InlineKeyboardButton(f"{mark} {label}", callback_data=f"a:accs:{0}:{val}")
    rows.append([_bt("All", "all"), _bt("🎁 Trial", "trial"), _bt("👤 Regular", "regular")])
    pager = []
    if pages > 1:
        pager = [
            InlineKeyboardButton("‹", callback_data=f"a:accs:{page-1}:{flt}") if page > 0 else InlineKeyboardButton(" ", callback_data="a:noop"),
            InlineKeyboardButton(f"{page+1}/{pages}", callback_data="a:noop"),
            InlineKeyboardButton("›", callback_data=f"a:accs:{page+1}:{flt}") if page < pages-1 else InlineKeyboardButton(" ", callback_data="a:noop"),
        ]
    if pager: rows.append(pager)
    rows.append([InlineKeyboardButton("🔎 Search", callback_data="a:find"),
                 InlineKeyboardButton("➕ New", callback_data="a:new")])
    rows.append(nav_row(home_cb="a:home", refresh_cb=f"a:accs:{page}:{flt}"))
    title = {"trial":"🎁 Trial accounts","regular":"👤 Regular accounts"}.get(flt, "📦 Accounts")
    await screen(update, f"{title} · {len(accts)} total",
                 InlineKeyboardMarkup(rows))


def _purchase_summary(purchase: dict) -> tuple[list[str], dict[str, str]]:
    accounts = purchase["accounts"]
    protocols = list(dict.fromkeys(PROTO_LABEL.get(a["protocol"], a["protocol"].upper()) for a in accounts))
    nodes = {node["id"]: node["name"] for a in accounts for node in a["nodes"]}
    return protocols, nodes


async def admin_purchased_accounts(update: Update, page: int, notice: str = ""):
    page = max(0, min(page, 10000))
    admin_id = update.effective_user.id
    try:
        data = as_dict(await agent("GET", f"/bot/admin/purchased-accounts?adminId={admin_id}&page={page}"))
    except Exception as exc:
        return await screen(update, hero("🛍 Purchased accounts", h(_clean_err(exc))), kb(nav_row(home_cb="a:home")))
    purchases = as_list(data.get("items"))
    rows = []
    for purchase in purchases:
        protocols, nodes = _purchase_summary(purchase)
        protocol = protocols[0][:14] if len(protocols) == 1 else f"{len(protocols)} protocols"
        node = next(iter(nodes.values()))[:18] if len(nodes) == 1 else f"{len(nodes)} nodes"
        buyer = str(purchase.get("buyer") or purchase["telegramId"] or "Buyer")[:22]
        rows.append([InlineKeyboardButton(f"{buyer} · {protocol} · {node}", callback_data=f"a:po:{page}:{purchase['id']}:0")])
    pager = []
    if page:
        pager.append(InlineKeyboardButton("‹ Previous", callback_data=f"a:pb:{page-1}"))
    if data.get("hasMore"):
        pager.append(InlineKeyboardButton("Next ›", callback_data=f"a:pb:{page+1}"))
    body = hero("🛍 Purchased accounts", "Buyer · Connection type · Nodes" if purchases else "No purchases on this page.")
    if notice:
        body += f"\n\n{h(notice)}"
    await screen(update, body, kb(*rows, pager, nav_row(home_cb="a:home", refresh_cb=f"a:pb:{page}")))


async def admin_purchase_detail(update: Update, page: int, order_id: str, node_page: int = 0, notice: str = ""):
    admin_id = update.effective_user.id
    back = f"a:pb:{page}"
    try:
        purchase = as_dict(await agent("GET", f"/bot/admin/purchased-accounts/{order_id}?adminId={admin_id}"))
    except Exception as exc:
        return await screen(update, hero("🛍 Purchased account", h(_clean_err(exc))), kb(nav_row(home_cb="a:home", back_cb=back)))
    protocols, nodes = _purchase_summary(purchase)
    body = hero("🛍 Purchased account", h(purchase["planName"][:100]))
    body += (f"\n\n👤 <b>{h(str(purchase.get('buyer') or 'Buyer')[:100])}</b> · <code>{h(purchase['telegramId'])}</code>"
             f"\n🧾 <code>{h(order_id)}</code>\n🌐 {len(nodes)} nodes · {len(protocols)} protocols")
    if purchase.get("appealedAt"):
        body += "\n📩 <b>Customer appeal pending</b>"
    lines = []
    for account in purchase["accounts"]:
        protocol = PROTO_LABEL.get(account["protocol"], account["protocol"].upper())
        status = account.get("remarks") or account["status"]
        for node in account["nodes"] or [{"name": "No assigned node"}]:
            lines.append(f"• <b>{h(protocol)}</b> · {h(node['name'][:72])}\n"
                         f"  <code>{h(account['username'][:48])}</code> · {h(status)}")
    size = 10
    pages = max(1, (len(lines) + size - 1) // size)
    node_page = max(0, min(node_page, pages - 1))
    body += "\n\n" + "\n".join(lines[node_page * size:(node_page + 1) * size])
    if notice:
        body += f"\n\n{h(notice)}"
    states = {account.get("purchaseState") for account in purchase["accounts"]}
    active = any(account["status"] == "active" for account in purchase["accounts"])
    actions = [
        ("⏸ Hold", "hold", active), ("🚫 Suspend", "suspend", active),
        ("▶️ Unhold", "resume", "hold" in states), ("✅ Unsuspend", "unsuspend", "suspend" in states),
        ("🗑 Delete / cancel", "cancel", any(state != "cancel" for state in states)),
        ("♻️ Restore", "restore", "cancel" in states),
    ]
    buttons = [InlineKeyboardButton(label, callback_data=f"a:pc:{page}:{order_id}:{action}")
               for label, action, available in actions if available]
    controls = [buttons[i:i+2] for i in range(0, len(buttons), 2)]
    pager = []
    if node_page:
        pager.append(InlineKeyboardButton("‹ Nodes", callback_data=f"a:po:{page}:{order_id}:{node_page-1}"))
    if node_page + 1 < pages:
        pager.append(InlineKeyboardButton("More nodes ›", callback_data=f"a:po:{page}:{order_id}:{node_page+1}"))
    await screen(update, body, kb(pager, *controls, nav_row(home_cb="a:home", back_cb=back)))


async def admin_purchase_action(update: Update, page: int, order_id: str, action: str, confirm: bool):
    labels = {
        "hold": ("⏸ Hold access", "Pause active accounts on all assigned nodes."),
        "resume": ("▶️ Lift hold", "Resume accounts placed on hold from this screen."),
        "suspend": ("🚫 Suspend access", "Disable the current VPN access for this purchase."),
        "unsuspend": ("✅ Lift suspension", "Resume accounts suspended from this screen."),
        "cancel": ("🗑 Delete / cancel", "Withdraw all access and keep the purchase available to restore."),
        "restore": ("♻️ Restore purchase", "Return each account to its previous state. Expired accounts still need renewal."),
    }
    title, detail = labels[action]
    back = f"a:po:{page}:{order_id}:0"
    if not confirm:
        buttons = [InlineKeyboardButton(title, callback_data=f"a:pa:{page}:{order_id}:{action}"),
                   InlineKeyboardButton("‹ Back", callback_data=back)]
        return await screen(update, hero(title, detail) + f"\n\n🧾 <code>{h(order_id)}</code>", kb(buttons))
    try:
        result = as_dict(await agent("POST", f"/bot/admin/purchased-accounts/{order_id}", json={
            "adminId": str(update.effective_user.id), "action": action,
        }))
    except Exception as exc:
        return await screen(update, hero(title, h(_clean_err(exc))), kb(nav_row(home_cb="a:home", back_cb=back)))
    changed = int(result.get("changed") or 0)
    await admin_purchase_detail(update, page, order_id, notice=f"✅ {changed} account(s) updated.")


def _account_card(a: dict) -> str:
    used = fmt_bytes(a.get("usedBytes"))
    quota = a.get("quotaGb") or 0
    proto_lbl = PROTO_LABEL.get(a['protocol'], a['protocol'].upper())
    status = (a.get("status") or "?").capitalize()
    status_emoji = {"active":"🟢","locked":"🔒","suspended":"⛔","expired":"⌛","pending":"⏸","trial":"🎁"}.get((a.get("status") or "").lower(), "•")
    online = a.get("online") or 0
    ip_lbl = "∞" if not a.get("ipLimit") else str(a.get("ipLimit"))
    quota_lbl = "∞" if not quota else f"{quota} GB"
    lines = [
        f"👤 <b>{h(a['username'])}</b>  ·  {proto_lbl}",
        "─────────────────────",
        f"{status_emoji} <b>Status</b>    {h(status)}",
        f"⏳ <b>Expires</b>   {h((a.get('expiresAt') or '')[:10])}  ·  <b>{h(time_left(a.get('expiresAt','')))}</b> left",
        f"📦 <b>Used</b>      {used}  /  {quota_lbl}",
        f"🌐 <b>IP</b>        {online} online  ·  limit {ip_lbl}",
    ]
    if a.get("telegramId"):
        lines.append(f"💬 <b>TG</b>        <code>{h(a.get('telegramId'))}</code>")
    if a.get("planName"):
        lines.append(f"🛍 <b>Plan</b>  {h(a['planName'])}")
    if a.get("paymentOrderId"):
        lines.append(f"🧾 <b>Order</b>  <code>{h(a['paymentOrderId'])}</code>")
    flags = []
    if a.get("blockTorrent") is False: flags.append("🧲 torrents allowed")
    if flags:
        lines += ["─────────────────────", "  ·  ".join(flags)]
    return "\n".join(lines)



def _account_kb(a: dict) -> InlineKeyboardMarkup:
    aid = a["id"]
    unlocked = bool(a.get("unlockAll"))
    torrent_allowed = a.get("blockTorrent") is False
    rows = [
        [InlineKeyboardButton("+7d", callback_data=f"a:ext:{aid}:7"),
         InlineKeyboardButton("+30d", callback_data=f"a:ext:{aid}:30"),
         InlineKeyboardButton("+1y", callback_data=f"a:ext:{aid}:365")],
        [InlineKeyboardButton("♻️ Reset traffic", callback_data=f"a:cf:rst:{aid}"),
         InlineKeyboardButton("▶️ Resume", callback_data=f"a:unlk:{aid}") if a.get("status") == "locked" else InlineKeyboardButton("⏸ Hold access", callback_data=f"a:cf:lock:{aid}")],
    ]
    if a.get("protocol") == "ssh":
        # Note: "Unlock all sites" is intentionally panel-only. Admins manage the
        # global site blocklist from the web panel, not from Telegram.
        rows.append([InlineKeyboardButton(
            "🚫 Block torrent" if torrent_allowed else "🧲 Allow torrent",
            callback_data=f"a:torr:{aid}:{0 if torrent_allowed else 1}")])
    rows.append([InlineKeyboardButton("📈 Usage logs", callback_data=f"a:ausg:{aid}:30d"),
                 InlineKeyboardButton("👁 Show config", callback_data=f"a:scfg:{aid}"),
                 InlineKeyboardButton("📋 Send to user", callback_data=f"a:cfg:{aid}")])
    rows.append([InlineKeyboardButton("🗑 Delete subscription", callback_data=f"a:cf:del:{aid}")])
    rows.append(nav_row(home_cb="a:home", back_cb="a:accs:0", refresh_cb=f"a:acc:{aid}"))
    return InlineKeyboardMarkup(rows)


async def _fetch_account(aid: str) -> Optional[dict]:
    try:
        return as_dict(await agent("GET", f"/bot/admin/accounts/{aid}"))
    except Exception:
        return None


async def admin_account_show(update: Update, context: ContextTypes.DEFAULT_TYPE, aid: str, note: str = ""):
    a = await _fetch_account(aid)
    if not a:
        return await screen(update, "Account not found.", kb(nav_row(home_cb="a:home", back_cb="a:accs:0")))
    text = _account_card(a) + (f"\n\n<i>{h(note)}</i>" if note else "")
    await screen(update, text, _account_kb(a))


async def admin_extend(update: Update, context: ContextTypes.DEFAULT_TYPE, aid: str, days: int):
    try:
        r = as_dict(await agent("POST", f"/bot/admin/accounts/{aid}/extend", json={"days": days}))
        await admin_account_show(update, context, aid, f"✅ Extended +{days}d → {(r.get('expiresAt') or '')[:10]}")
        await _notify_account_owner(context, aid, f"⏰ Your account was extended by {days} days.")
    except Exception as e:
        await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))


async def admin_confirm(update: Update, context: ContextTypes.DEFAULT_TYPE, verb: str, aid: str):
    """Show confirmation for destructive actions."""
    if verb == "del":
        account = await _fetch_account(aid)
        if not account:
            return await screen(update, "⚠️ Account could not be loaded. Refresh and try again.", kb(nav_row(home_cb="a:home")))
        order_id = str(account.get("paymentOrderId") or "")
        if re.fullmatch(r"pay-[A-Za-z0-9_-]{1,32}", order_id):
            return await admin_purchase_action(update, 0, order_id, "cancel", False)
    labels = {"del": ("Cancel subscription", "The customer will lose access and receive a Telegram message."),
              "rst": ("♻️ Reset traffic", "This zeroes the user's counted traffic."),
              "lock": ("⏸ Hold subscription", "Access pauses until you resume the subscription.")}
    title, desc = labels.get(verb, (verb, ""))
    await screen(update, f"<b>{title}</b>\n\n{desc}\n\nAre you sure?",
        kb([InlineKeyboardButton("✅ Yes, do it", callback_data=f"a:go:{verb}:{aid}"),
            InlineKeyboardButton("« Cancel", callback_data=f"a:acc:{aid}")]))


async def admin_go(update: Update, context: ContextTypes.DEFAULT_TYPE, verb: str, aid: str):
    try:
        if verb == "del":
            account = await _fetch_account(aid)
            if not account:
                return await screen(update, "⚠️ Account could not be loaded. Refresh and try again.", kb(nav_row(home_cb="a:home")))
            order_id = str(account.get("paymentOrderId") or "")
            if re.fullmatch(r"pay-[A-Za-z0-9_-]{1,32}", order_id):
                return await admin_purchase_action(update, 0, order_id, "cancel", False)
            await agent("DELETE", f"/bot/admin/accounts/{aid}")
            return await screen(update, "Subscription cancelled.",
                                kb(nav_row(home_cb="a:home", back_cb="a:accs:0")))
        elif verb == "rst":
            await agent("POST", f"/bot/admin/accounts/{aid}/reset-traffic")
            note = "♻️ Traffic reset."
        elif verb == "lock":
            await agent("POST", f"/bot/admin/accounts/{aid}/lock")
            note = "🔒 Account locked."
        else:
            return
        await admin_account_show(update, context, aid, note)
    except Exception as e:
        await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))


async def admin_unlock(update: Update, context: ContextTypes.DEFAULT_TYPE, aid: str):
    try:
        await agent("POST", f"/bot/admin/accounts/{aid}/unlock")
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))
    await admin_account_show(update, context, aid, "🔓 Account unlocked.")


async def admin_unlock_sites(update: Update, context: ContextTypes.DEFAULT_TYPE, aid: str, on: int):
    try:
        await agent("POST", f"/bot/admin/accounts/{aid}/unlock-sites", json={"on": bool(on)})
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))
    await admin_account_show(update, context, aid,
        "🌐 Sites unlocked." if on else "🔒 Site block re-enabled.")


async def admin_torrent(update: Update, context: ContextTypes.DEFAULT_TYPE, aid: str, allow: int):
    try:
        await agent("POST", f"/bot/admin/accounts/{aid}/torrent", json={"allow": bool(allow)})
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))
    await admin_account_show(update, context, aid,
        "🧲 Torrents allowed." if allow else "🚫 Torrents blocked.")


async def admin_send_config(update: Update, context: ContextTypes.DEFAULT_TYPE, aid: str):
    """Send the full config summary to the account's owner in Telegram."""
    a = await _fetch_account(aid)
    if not a:
        return await screen(update, "Account not found.", kb(nav_row(home_cb="a:home")))
    tg_id = a.get("telegramChatId") or a.get("telegramId") or a.get("owner_tg_id")
    if not tg_id:
        return await screen(update, "This account has no Telegram owner linked.",
                            kb(nav_row(home_cb="a:home", back_cb=f"a:acc:{aid}")))
    summary = await _build_account_summary(aid)
    try:
        # Chunk on section dividers to stay under Telegram's 4096 limit.
        chunks: list[str] = []
        buf = ""
        for part in summary.split("─────────────────────"):
            piece = ("─────────────────────" + part) if buf else part
            if len(buf) + len(piece) > 3800 and buf:
                chunks.append(buf)
                buf = part
            else:
                buf += piece
        if buf:
            chunks.append(buf)
        for chunk in chunks or [summary]:
            await context.bot.send_message(int(tg_id), chunk, parse_mode=ParseMode.HTML,
                                           disable_web_page_preview=True)
    except Exception as e:
        return await screen(update, f"❌ Send failed: {h(_clean_err(e))}",
                            kb(nav_row(home_cb="a:home", back_cb=f"a:acc:{aid}")))
    await admin_account_show(update, context, aid, "✅ Full config sent to user.")


async def admin_show_config(update: Update, context: ContextTypes.DEFAULT_TYPE, aid: str):
    """Render the full account config inline for the admin (viewable anytime)."""
    summary = await _build_account_summary(aid)
    back = kb(nav_row(home_cb="a:home", back_cb=f"a:acc:{aid}", refresh_cb=f"a:scfg:{aid}"))
    chat_id = update.effective_chat.id if update.effective_chat else None
    # Chunk on section dividers to stay under Telegram's 4096 limit.
    chunks: list[str] = []
    buf = ""
    for part in summary.split("─────────────────────"):
        piece = ("─────────────────────" + part) if buf else part
        if len(buf) + len(piece) > 3800 and buf:
            chunks.append(buf); buf = part
        else:
            buf += piece
    if buf:
        chunks.append(buf)
    if not chunks:
        chunks = [summary]
    # First chunk edits the current screen; extra chunks are sent as follow-ups.
    await screen(update, chunks[0], back if len(chunks) == 1 else None)
    if chat_id and len(chunks) > 1:
        for i, chunk in enumerate(chunks[1:], start=1):
            await context.bot.send_message(
                chat_id, chunk, parse_mode=ParseMode.HTML, disable_web_page_preview=True,
                reply_markup=back if i == len(chunks) - 1 else None,
            )




async def _build_account_summary(aid: str) -> str:
    try:
        d = as_dict(await agent("GET", f"/accounts/{aid}/detail"))
    except Exception as e:
        return f"❌ {h(_clean_err(e))}"
    a = d.get("account") or {}
    dl = d.get("daysRemaining", days_left(a.get("expiresAt", "")))
    proto = (a.get("protocol") or "").lower()
    is_ssh = proto == "ssh"
    proto_lbl = PROTO_LABEL.get(proto, proto.upper())
    host = d.get("host") or a.get("host") or ""
    tls = ", ".join(map(str, d.get("tlsPorts") or [])) or "443"
    pln = ", ".join(map(str, d.get("plainPorts") or [])) or "80"
    quota_lbl = "Unlimited" if not a.get("quotaGb") else f"{a['quotaGb']} GB"
    ip_lbl = "Unlimited" if not a.get("ipLimit") else str(a.get("ipLimit"))
    lines = [
        f"📄 <b>Your {h(BRAND_NAME)} account</b>",
        f"👤 <b>{h(a.get('username'))}</b>  ·  {proto_lbl}",
        "─────────────────────",
        "🔑 <b>Credentials</b>",
        f"🌐 Host   <code>{h(host)}</code>",
        f"👤 User   <code>{h(a.get('username'))}</code>",
    ]
    if a.get("password"):
        lines.append(f"🔒 Pass   <code>{h(a['password'])}</code>")
    if is_ssh:
        lines += [
            f"🔐 TLS    <code>{h(tls)}</code>",
            f"📶 Plain  <code>{h(pln)}</code>",
        ]
    lines += [
        "─────────────────────",
        "📅 <b>Plan</b>",
        f"⏳ Expires   {h((a.get('expiresAt') or '')[:10])} · <b>{h(time_left(a.get('expiresAt','')))}</b> left",
        f"📊 Quota     <b>{quota_lbl}</b> · used {fmt_bytes(a.get('usedBytes'))}",
        f"🖧 IP limit  <b>{ip_lbl}</b>",
    ]
    tr = d.get("traffic") or {}
    if tr:
        lines += [
            "─────────────────────",
            "📈 <b>Usage</b>",
            f"📅 Today   <b>{fmt_bytes(tr.get('today'))}</b>",
            f"🗓 Week    <b>{fmt_bytes(tr.get('week'))}</b>",
            f"📆 Month   <b>{fmt_bytes(tr.get('month'))}</b>",
            f"∑ 30 days  <b>{fmt_bytes(tr.get('last30d'))}</b>",
        ]
    if d.get("statusUrl"):
        lines.append(f"\n🔗 <b>Status page:</b> {d['statusUrl']}")
    profs = [p for p in as_list(d.get("connectionProfiles")) if isinstance(p, dict)]
    if profs and not is_ssh:
        ports = sorted({p.get("port") for p in profs if p.get("port")})
        transports = sorted({(p.get("label") or "").split("·")[0].strip() for p in profs if p.get("label")})
        lines.append("─────────────────────")
        lines.append(f"📡 <b>Connection links</b> ({len(profs)})")
        if ports:
            lines.append(f"🔌 Ports: <code>{h(', '.join(map(str, ports)))}</code>")
        if transports:
            lines.append(f"🧬 Transports: <code>{h(', '.join(transports))}</code>")
        for p in profs:
            lines.append(f"\n• <b>{h(p.get('label'))}</b> · <code>{h(p.get('host'))}:{p.get('port')}</code>")
            lines.append(f"<pre>{h(p.get('link',''))}</pre>")
    cdns = [c for c in as_list(d.get("cdns")) if isinstance(c, dict)]
    if cdns:
        lines.append("─────────────────────")
        lines.append(f"☁️ <b>CDN endpoints</b> ({len(cdns)}) · <i>use as host</i>")
        for c in cdns:
            lines.append(f"• <b>{h(c.get('name'))}</b>\n<code>{h(c.get('url'))}</code>")
    return "\n".join(lines)


# ---- Find & New -------------------------------------------------------------
async def admin_find(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not update.effective_chat or update.effective_chat.type != "private":
        return await screen(update, "Open a private chat with the bot to search for customers.", None)
    context.user_data["adm_await"] = "find"
    await screen(update, hero("Find a customer or subscription", "Send a name, username, Telegram ID, referral code, or account ID."),
                 kb(nav_row(home_cb="a:home")))


async def admin_search(update: Update, context: ContextTypes.DEFAULT_TYPE, query: str):
    if not update.effective_chat or update.effective_chat.type != "private" or not query.strip():
        return await admin_find(update, context)
    try:
        results = as_dict(await agent("GET", "/bot/admin/search", params={"search": query.strip()[:80]}))
    except PanelError:
        return await screen(update, "Search is temporarily unavailable.", kb([InlineKeyboardButton("Try again", callback_data="a:find")], nav_row(home_cb="a:home")))
    customers = [u for u in as_list(results.get("customers")) if isinstance(u, dict) and u.get("telegramId")]
    subscriptions = [a for a in as_list(results.get("subscriptions")) if isinstance(a, dict) and a.get("id")]
    rows = [[InlineKeyboardButton(f"Customer · {str(u.get('name') or u['telegramId'])[:40]}", callback_data=f"a:usr:{u['telegramId']}")]
            for u in customers]
    rows += [[InlineKeyboardButton(f"Subscription · {str(a.get('username') or a['id'])[:33]} · {str(a.get('protocol') or '').upper()}",
                                   callback_data=f"a:acc:{a['id']}")] for a in subscriptions]
    rows.append([InlineKeyboardButton("Search again", callback_data="a:find")])
    rows.append(nav_row(home_cb="a:home"))
    summary = f"{len(customers)} customers · {len(subscriptions)} subscriptions" if customers or subscriptions else "No matches. Try a name or exact Telegram ID."
    await screen(update, hero("Search results", summary), kb(*rows))


async def admin_new(update: Update, context: ContextTypes.DEFAULT_TYPE, customer: str = ""):
    for key in ("new_acc", "new_acc_protos", "new_acc_trial", "new_acc_plan", "adm_await"):
        context.user_data.pop(key, None)
    context.user_data["new_acc_customer"] = customer
    try:
        plans = as_list((await _catalog(update)).get("plans"))
        notice = ""
    except PanelError as error:
        plans = []
        notice = f"\n<i>{h(error)}</i>"
    rows = [[InlineKeyboardButton("✍️ Manual (custom)", callback_data="a:new:m")]]
    for p in [p for p in plans if p.get("active")]:
        rows.append([InlineKeyboardButton(
            f"📋 {p['name']} · {p['durationDays']}d",
            callback_data=f"a:new:p:{p['id']}")])
    rows.append(nav_row(home_cb="a:home"))
    await screen(update,
        "➕ <b>New account</b>\nPick a plan or create a manual account." + notice,
        InlineKeyboardMarkup(rows))


async def admin_new_plan(update: Update, context: ContextTypes.DEFAULT_TYPE, plan_id: str):
    catalog = await _catalog(update)
    plan = next((p for p in catalog["plans"] if p["id"] == plan_id and p["active"]), None)
    choices = _plan_protocol_choices(plan or {})
    if not choices:
        return await screen(update, "This plan is unavailable. Check that it is on sale and has delivery nodes.",
                            kb(nav_row(home_cb="a:home", back_cb="a:new")))
    context.user_data["new_acc_plan"] = plan
    if len(choices) == 1:
        return await admin_new_plan_choice(update, context, 0)
    rows = [[InlineKeyboardButton(label, callback_data=f"a:npc:{index}")] for index, (_, label) in enumerate(choices)]
    await screen(update, f"➕ <b>{h(plan['name'])}</b>\nChoose the connection type.",
                 kb(*rows, nav_row(home_cb="a:home", back_cb="a:new")))


async def admin_new_plan_choice(update: Update, context: ContextTypes.DEFAULT_TYPE, index: int):
    plan = as_dict(context.user_data.get("new_acc_plan"))
    choices = _plan_protocol_choices(plan)
    if not 0 <= index < len(choices):
        return await screen(update, "Choose the plan again.", kb(nav_row(home_cb="a:home", back_cb="a:new")))
    choice, label = choices[index]
    protocols = as_list(as_dict(plan.get("protocolsByChoice")).get(choice))
    if not protocols:
        return await screen(update, "The plan has no provisionable connection types.", kb(nav_row(home_cb="a:home", back_cb="a:new")))
    context.user_data["new_acc"] = {
        "planId": plan["id"], "planChoice": choice, "protocols": protocols,
        "durationDays": plan["durationDays"], "quotaGb": plan["quotaGb"], "ipLimit": plan["ipLimit"],
    }
    context.user_data["adm_await"] = "new:username"
    await screen(update, f"<b>{h(plan['name'])}</b> · {h(label)}\nSend the account username.",
                 kb(nav_row(home_cb="a:home", back_cb="a:new")))


async def admin_new_manual(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Multi-select protocol picker. Admins can pick as many as they want; one account is created per protocol (shared username)."""
    context.user_data.setdefault("new_acc_protos", [])
    picked = list(context.user_data["new_acc_protos"])
    rows = []
    for code, label in ADMIN_PROTOCOLS:
        mark = "✅ " if code in picked else "▫️ "
        rows.append([InlineKeyboardButton(f"{mark}{label}", callback_data=f"a:npt:{code}")])
    is_trial = bool(context.user_data.get("new_acc_trial"))
    rows.append([InlineKeyboardButton(
        ("✅ " if is_trial else "▫️ ") + "🎁 Create as trial account",
        callback_data="a:ntr")])
    rows.append([InlineKeyboardButton(f"➡️ Continue ({len(picked)})", callback_data="a:npx")])
    rows.append(nav_row(home_cb="a:home", back_cb="a:new"))
    await screen(update,
        "Pick one or more protocols — one account per protocol will be created (shared username).\n"
        "Basic edition has no automatic free trials, but admins can still hand one out manually here.",
        InlineKeyboardMarkup(rows))


async def admin_new_proto_toggle(update: Update, context: ContextTypes.DEFAULT_TYPE, proto: str):
    picked = context.user_data.setdefault("new_acc_protos", [])
    if proto in picked:
        picked.remove(proto)
    else:
        picked.append(proto)
    return await admin_new_manual(update, context)


async def admin_new_toggle_trial(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Admin-only manual trial toggle. Wires the account-creation path to
    status 'trial' — this is the only way to grant a trial in Basic edition,
    where the automatic self-service trial system is turned off."""
    context.user_data["new_acc_trial"] = not context.user_data.get("new_acc_trial")
    return await admin_new_manual(update, context)


async def admin_new_proto_continue(update: Update, context: ContextTypes.DEFAULT_TYPE):
    picked = context.user_data.get("new_acc_protos") or []
    if not picked:
        return await screen(update, "Pick at least one protocol.",
                            kb(nav_row(home_cb="a:home", back_cb="a:new:m")))
    is_trial = bool(context.user_data.pop("new_acc_trial", False))
    context.user_data["new_acc"] = {"protocols": list(picked), "durationDays": 30, "quotaGb": 0, "ipLimit": 0}
    if is_trial:
        context.user_data["new_acc"]["trial"] = True
    context.user_data["adm_await"] = "new:username"
    label = ", ".join(p.upper() for p in picked)
    await screen(update,
        f"Protocols: <b>{label}</b>\nSend the username (3–32 chars, letters/numbers/_-):",
        kb(nav_row(home_cb="a:home", back_cb="a:new:m")))



async def _admin_confirm_new(update: Update, context: ContextTypes.DEFAULT_TYPE):
    d = context.user_data.get("new_acc") or {}
    protos = d.get("protocols") or ([d["protocol"]] if d.get("protocol") else [])
    text = (
        f"<b>Confirm new account</b>\n"
        f"Username: <code>{h(d.get('username'))}</code>\n"
        f"Password: <code>{h(d.get('password'))}</code>\n"
        f"Protocols: <b>{', '.join(p.upper() for p in protos) or '—'}</b>\n"
        f"Duration: <b>{d.get('durationDays')}d</b>\n"
        f"Quota: <b>{d.get('quotaGb') or '∞'} GB</b> · IP limit: <b>{d.get('ipLimit') or '∞'}</b>"
        + ("\n🎁 <b>Trial account</b>" if d.get("trial") else "")
    )
    await screen(update, text, kb(
        [InlineKeyboardButton("✅ Create", callback_data="a:new:go"),
         InlineKeyboardButton("« Cancel", callback_data="a:home")]))


async def admin_new_go(update: Update, context: ContextTypes.DEFAULT_TYPE):
    d = context.user_data.pop("new_acc", None) or {}
    protos = d.get("protocols") or ([d["protocol"]] if d.get("protocol") else [])
    if not protos:
        return await screen(update, "❌ No protocol selected.", kb(nav_row(home_cb="a:home")))
    created: List[dict] = []
    errors: List[str] = []
    shared_id = str(_uuid.uuid4())
    customer = context.user_data.pop("new_acc_customer", None)
    for proto in protos:
        payload = {k: v for k, v in d.items() if k != "protocols"}
        payload["protocol"] = proto
        try:
            acc = as_dict(await agent("POST", "/bot/admin/accounts", timeout=40, json={
                **payload, "adminId": str(update.effective_user.id), "uuid": shared_id, "telegramId": customer or None,
            }))
            created.append(acc)
        except Exception as e:
            errors.append(f"{proto.upper()}: {_clean_err(e)}")
    context.user_data.pop("new_acc", None)
    context.user_data.pop("new_acc_protos", None)
    context.user_data.pop("new_acc_plan", None)
    if not created:
        return await screen(update, "❌ " + h("\n".join(errors) or "Failed."),
                            kb(nav_row(home_cb="a:home")))
    lines = [f"✅ <b>Created {len(created)} account(s)</b>"]
    for a in created:
        state = " · provisioning pending" if a.get("status") == "pending" else ""
        login = a.get("loginUsername") or a.get("username") or ""
        lines.append(f"• <code>{h(login)}</code> · {(a.get('protocol') or '').upper()}{state}")
        if a.get("password"):
            lines.append(f"   🔒 Password: <code>{h(a['password'])}</code>")
        elif a.get("uuid"):
            lines.append(f"   🔑 UUID: <code>{h(a['uuid'])}</code>")
    if errors:
        lines.append("\n⚠️ " + h("; ".join(errors)))
    rows = [[InlineKeyboardButton(f"📦 Open {(a.get('protocol') or '').upper()}",
                                  callback_data=f"a:acc:{a.get('id')}")] for a in created if a.get("id")]
    rows.append(nav_row(home_cb="a:home"))
    await screen(update, "\n".join(lines), InlineKeyboardMarkup(rows))



# ---- Payments ---------------------------------------------------------------
async def admin_payments(update: Update, context: ContextTypes.DEFAULT_TYPE):
    try:
        pays = [p for p in as_list(await agent("GET", "/payments")) if isinstance(p, dict)]
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))
    pending = [p for p in (pays or []) if p.get("status") == "pending"]
    recent = [p for p in (pays or []) if p.get("status") != "pending"][:5]
    lines = [f"💰 <b>Payments</b> · pending: <b>{len(pending)}</b>"]
    rows: List[List[InlineKeyboardButton]] = []
    if pending:
        lines.append("\n<b>Awaiting approval</b>")
        for p in pending[:8]:
            lines.append(f"• <code>{h(p.get('id'))}</code> · {h(p.get('planName') or '')} · "
                         f"{(p.get('amountCents') or 0)/100:.2f}")
            rows.append([
                InlineKeyboardButton(f"✅ Approve {p['id'][-6:]}", callback_data=f"a:pyok:{p['id']}"),
                InlineKeyboardButton("❌ Reject", callback_data=f"a:pyno:{p['id']}"),
            ])
    if recent:
        lines.append("\n<b>Recent payment decisions</b>")
        for p in recent:
            states = {"approved": "✅ Received", "rejected": "❌ Rejected", "on_hold": "⏸ On hold", "failed": "⚠️ Failed"}
            label = states.get(p.get("status"), "• " + h(p.get("status") or "Unknown"))
            lines.append(f"{label} · {h(p.get('planName') or 'Plan')} · {h(p.get('telegramName') or p.get('telegramId') or '')} · ${(p.get('amountCents') or 0)/100:,.2f}")
    rows.append(nav_row(home_cb="a:home", refresh_cb="a:pay"))
    await screen(update, "\n".join(lines), InlineKeyboardMarkup(rows))


async def admin_pay_action(update: Update, context: ContextTypes.DEFAULT_TYPE, pid: str, ok: bool):
    if not ok:
        # Show a two-button prompt: add a reason, or reject without one.
        try:
            await update.callback_query.edit_message_reply_markup(reply_markup=None)
        except Exception:
            pass
        return await update.callback_query.message.reply_text(
            f"❌ Reject order <code>{h(pid)}</code>?\n"
            "Choose whether to include a reason for the buyer.",
            parse_mode=ParseMode.HTML,
            reply_markup=InlineKeyboardMarkup([
                [InlineKeyboardButton("✍️ Add reason", callback_data=f"a:pyrr:{pid}")],
                [InlineKeyboardButton("❌ Reject without reason", callback_data=f"a:pyrn:{pid}")],
            ]))
    try:
        resp = await agent("POST", f"/payments/{pid}/approve")
    except Exception as e:
        # payments_approve now HARD-FAILS with 500 when no protocol provisioned.
        # Surface that to the admin instead of the old cheery "Provisioning…".
        return await screen(update,
                            f"⚠️ <b>Approve failed</b> for <code>{h(pid)}</code>\n"
                            f"{h(_clean_err(e))}\n\n"
                            "The order is now marked <b>failed</b>. Customer's "
                            "funds were NOT auto-refunded — top up manually if "
                            "needed, or investigate the collision/error.",
                            kb(nav_row(home_cb="a:home", back_cb="a:pay")))
    provisioned = (resp or {}).get("provisioned") or []
    errors = (resp or {}).get("errors") or []
    if errors and provisioned:
        note = ("⚠️ <b>Payment approved — partial provision</b>\n"
                f"Provisioned: <b>{h(' + '.join(provisioned))}</b>\n"
                f"Skipped: <code>{h('; '.join(errors))}</code>")
    elif provisioned:
        note = (f"✅ Payment approved · <b>{h(' + '.join(provisioned))}</b> provisioned.")
    else:
        note = "✅ Payment approved."
    try:
        await update.callback_query.edit_message_reply_markup(reply_markup=None)
    except Exception:
        pass
    await screen(update, note, kb(nav_row(home_cb="a:home", back_cb="a:pay")))


async def admin_pay_reject_ask_reason(update: Update, context: ContextTypes.DEFAULT_TYPE, pid: str):
    context.user_data["adm_await"] = f"pay_reject:{pid}"
    try:
        await update.callback_query.edit_message_reply_markup(reply_markup=None)
    except Exception:
        pass
    return await update.callback_query.message.reply_text(
        f"✍️ Type a <b>rejection reason</b> for order <code>{h(pid)}</code>.\n"
        "It will be sent to the buyer. Send /skip to reject without a reason.",
        parse_mode=ParseMode.HTML)


async def admin_pay_reject_now(update: Update, context: ContextTypes.DEFAULT_TYPE, pid: str):
    try:
        await agent("POST", f"/payments/{pid}/reject", json={})
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))
    try:
        await update.callback_query.edit_message_reply_markup(reply_markup=None)
    except Exception:
        pass
    await screen(update, f"❌ Payment <code>{h(pid)}</code> rejected.",
                 kb(nav_row(home_cb="a:home", back_cb="a:pay")))



async def admin_topup_action(update: Update, context: ContextTypes.DEFAULT_TYPE, rid: str, ok: bool):
    if not ok:
        context.user_data["adm_await"] = f"tu_reject:{rid}"
        try:
            await update.callback_query.edit_message_reply_markup(reply_markup=None)
        except Exception:
            pass
        return await update.callback_query.message.reply_text(
            f"✍️ Type a <b>rejection reason</b> for top-up <code>{h(rid)}</code>.\n"
            "Send /skip to reject without a reason.",
            parse_mode=ParseMode.HTML)
    try:
        r = as_dict(await agent("POST", f"/bot/wallet/topup/{rid}/decide",
                                json={"approve": True, "note": "",
                                      "actor": f"tg:{update.effective_user.id}"}))
        note = ("✅ Top-up approved. Balance: "
                f"${(r.get('balanceAfter') or 0)/100:.2f}")
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))
    try:
        await update.callback_query.edit_message_reply_markup(reply_markup=None)
    except Exception:
        pass
    await screen(update, note, kb(nav_row(home_cb="a:home")))


async def admin_prepaid_action(update: Update, context: ContextTypes.DEFAULT_TYPE, rid: str, ok: bool):
    if not ok:
        context.user_data["adm_await"] = f"pp_reject:{rid}"
        try:
            await update.callback_query.edit_message_reply_markup(reply_markup=None)
        except Exception:
            pass
        return await update.callback_query.message.reply_text(
            f"✍️ Type a <b>rejection reason</b> for Prepaid plan <code>{h(rid)}</code>.\n"
            "Send /skip to reject without a reason.",
            parse_mode=ParseMode.HTML)
    try:
        r = as_dict(await agent("POST", f"/bot/wallet/prepaid/{rid}/decide",
                                json={"approve": True, "note": "",
                                      "actor": f"tg:{update.effective_user.id}"}))
        note = f"✅ Prepaid plan approved. Balance: {r.get('balanceAfter') or 0}"
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))
    try:
        await update.callback_query.edit_message_reply_markup(reply_markup=None)
    except Exception:
        pass
    await screen(update, note, kb(nav_row(home_cb="a:home")))



# ---- Broadcast --------------------------------------------------------------
BCAST_SEG = [("all", "Everyone"), ("active", "Active users"),
             ("expiring", "Expiring ≤ 3d"), ("heavy", "Top 20 heaviest"),
             ("trial", "Trial-only"), ("locked", "Locked / Suspended")]


async def admin_bcast(update: Update, context: ContextTypes.DEFAULT_TYPE):
    rows = [[InlineKeyboardButton(label, callback_data=f"a:bs:{code}")] for code, label in BCAST_SEG]
    rows.append(nav_row(home_cb="a:home"))
    await screen(update, "📢 <b>Broadcast</b>\nPick recipients:", InlineKeyboardMarkup(rows))


async def admin_bcast_seg(update: Update, context: ContextTypes.DEFAULT_TYPE, seg: str):
    try:
        r = as_dict(await agent("POST", "/bot/admin/broadcast",
                        json={"segment": seg, "text": "-", "dryRun": True}))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))
    context.user_data["adm_await"] = f"bcast:{seg}"
    await screen(update,
        f"📢 <b>Broadcast · {h(seg)}</b>\n"
        f"Recipients: <b>{r.get('count', 0)}</b>\n\n"
        f"Send one or more messages now — <b>text, photos, videos, audio, voice, "
        f"animations, or documents</b>. Multi-select in Telegram to send an album; "
        f"you can also send several messages back-to-back.\n"
        f"When you're done, send /done. Send /cancel to abort.",
        kb(nav_row(home_cb="a:home", back_cb="a:bcast")))


async def _bcast_deliver(update: Update, context: ContextTypes.DEFAULT_TYPE, seg: str) -> None:
    """Copy the admin's current message (any media/caption) to every target."""
    try:
        r = as_dict(await agent("POST", "/bot/admin/broadcast",
                        json={"segment": seg, "text": "-", "dryRun": True}))
    except Exception as e:
        await update.message.reply_text(f"❌ {h(_clean_err(e))}")
        return
    targets = as_list(r.get("targets"))
    src_chat = update.message.chat_id
    src_mid  = update.message.message_id
    status = await update.message.reply_text(
        f"📤 Broadcasting to <b>{len(targets)}</b> recipients…",
        parse_mode=ParseMode.HTML)
    sent = 0; failed = 0
    for tg in targets:
        try:
            await context.bot.copy_message(chat_id=int(tg),
                                           from_chat_id=src_chat,
                                           message_id=src_mid)
            sent += 1
        except Exception as e:
            failed += 1
            log.debug("bcast to %s failed: %s", tg, e)
        # gentle pacing to stay well under Telegram limits
        await asyncio.sleep(0.05)
    try:
        await status.edit_text(
            f"✅ Broadcast complete.\n"
            f"Delivered: <b>{sent}</b> / {len(targets)}"
            + (f"\n⚠️ Failed: <b>{failed}</b>" if failed else ""),
            parse_mode=ParseMode.HTML, reply_markup=admin_home_kb())
    except Exception:
        pass


async def admin_bcast_send(update: Update, context: ContextTypes.DEFAULT_TYPE, seg: str, text: str):
    """Legacy plain-text path — routes through copy_message for consistency."""
    await _bcast_deliver(update, context, seg)


# ---- Server -----------------------------------------------------------------
async def admin_server(update: Update, context: ContextTypes.DEFAULT_TYPE):
    try:    st = as_dict(await agent("GET", "/system/status"))
    except Exception as e: st = {"_err": _clean_err(e)}
    services = as_dict(st.get("services"))
    lines = ["🖥 <b>Server</b>"]
    if "_err" in st:
        lines.append(f"⚠️ {h(st['_err'])}")
    else:
        lines += [
            f"CPU: <b>{st.get('cpu',0):.0f}%</b> · RAM: <b>{st.get('memUsedPct',0):.0f}%</b> · "
            f"Disk: <b>{st.get('diskUsedPct',0):.0f}%</b>",
            f"Uptime: <b>{h(st.get('uptime',''))}</b>",
        ]
        lines.append("")
        for k in ("xray", "nginx", "ssh", "stunnel"):
            v = services.get(k)
            dot = "⚪" if v is None else ("🟢" if v else "🔴")
            lines.append(f"{dot} {k}")
    rows = [
        [InlineKeyboardButton("↻ xray", callback_data="a:svc:xray"),
         InlineKeyboardButton("↻ nginx", callback_data="a:svc:nginx")],
        [InlineKeyboardButton("↻ ZiVPN", callback_data="a:svc:zivpn"),
         InlineKeyboardButton("↻ Panel agent", callback_data="a:svc:autoscript-agent")],
        [InlineKeyboardButton("🛠 Repair", callback_data="a:repair"),
         InlineKeyboardButton("📜 Logs", callback_data="a:logs")],
        [InlineKeyboardButton("💾 Backup", callback_data="a:bk")],
    ]
    rows.append(nav_row(home_cb="a:home", refresh_cb="a:srv"))
    await screen(update, "\n".join(lines), InlineKeyboardMarkup(rows))


async def admin_svc_restart(update: Update, context: ContextTypes.DEFAULT_TYPE, svc: str):
    try:
        await agent("POST", f"/system/restart/{svc}")
        note = f"✅ Restarted <b>{svc}</b>."
    except Exception as e:
        note = f"❌ {h(_clean_err(e))}"
    await screen(update, note, kb(nav_row(home_cb="a:home", back_cb="a:srv")))


async def admin_repair(update: Update, context: ContextTypes.DEFAULT_TYPE):
    try:
        await agent("POST", "/system/repair")
        note = "🛠 Repair triggered."
    except Exception as e:
        note = f"❌ {h(_clean_err(e))}"
    await screen(update, note, kb(nav_row(home_cb="a:home", back_cb="a:srv")))


async def admin_logs(update: Update, context: ContextTypes.DEFAULT_TYPE):
    try:
        logs = [r for r in as_list(await agent("GET", "/logs?limit=15")) if isinstance(r, dict)]
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))
    lines = ["📜 <b>Recent activity</b>"]
    for r in (logs or [])[:15]:
        ts = (r.get("ts") or "")[:19].replace("T", " ")
        lines.append(f"<code>{h(ts)}</code> · {h(r.get('event') or r.get('type'))} · {h((r.get('message') or '')[:80])}")
    await screen(update, "\n".join(lines), kb(nav_row(home_cb="a:home", back_cb="a:srv", refresh_cb="a:logs")))


# ---- Backup -----------------------------------------------------------------
async def admin_backup(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await screen(update,
        "💾 <b>Backup &amp; Restore</b>\n\n"
        "• Tap <b>Backup now</b> to snapshot the database + configs and send it here.\n"
        "• To restore, upload a <code>autoscript-backup-*.tar.gz</code> file to this chat.",
        kb([InlineKeyboardButton("💾 Backup now", callback_data="a:bk:go")],
           nav_row(home_cb="a:home", back_cb="a:srv")))


async def admin_backup_now(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await screen(update, "💾 Creating backup…", None)
    try:
        r = as_dict(await agent("POST", "/bot/admin/backup/now", timeout=150))
        delivery = "Backup saved and sent to Telegram." if r.get("telegramDelivered") else "Backup saved. Download it from the panel’s Backups page."
        await screen(update,
            f"{delivery}\n<code>{h(r.get('id'))}</code> · {float(r.get('sizeBytes') or 0)/1024/1024:.2f} MB",
            kb(nav_row(home_cb="a:home", back_cb="a:bk")))
    except Exception as e:
        await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="a:home")))


# ============================================================================
#                              ROUTER
# ============================================================================
async def cmd_start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    raw = context.args[0].strip() if context.args else ""
    # Deep-link keywords bypass referral tracking and jump to a screen.
    deep = {
        "me": user_accounts, "accounts": user_accounts,
        "buy": user_buy, "plan": user_buy, "plans": user_buy, "trial": user_trial,
        "ref": user_ref, "profile": user_profile, "prof": user_profile,
        "sup": user_support, "support": user_support,
        "act": user_activity, "activity": user_activity,
        "dash": user_dashboard,
    }
    ref = "" if raw.lower() in deep else raw
    context.user_data.clear()
    if await is_admin(update):
        # Admins land on admin panel by default; can jump to user view.
        try:
            await get_user_ctx(update, ref)  # ensure profile exists
        except Exception: pass
        return await admin_home(update, context)
    if raw and raw.lower() in deep:
        # Make sure the profile exists before jumping into a subscreen.
        try: await get_user_ctx(update, "")
        except Exception: pass
        return await deep[raw.lower()](update, context)
    await user_home(update, context, ref=ref)



async def cmd_admin(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not await is_admin(update):
        return await update.message.reply_text("Not authorized.")
    await admin_home(update, context)


async def cmd_help(update: Update, context: ContextTypes.DEFAULT_TYPE):
    is_a = await is_admin(update)
    lines = [f"<b>{h(BRAND_NAME)} help</b>", "/start · Main menu", "/me · My subscriptions",
             "/plans · Buy or renew a plan", "/wallet · Balance and top-ups",
             "/support · Talk to support", "/cancel · Exit current action"]
    if is_a:
        lines += ["", "<b>Admin shortcuts</b>", "/find NAME · Find a customer or subscription",
                  "/payments · Review payments", "/manage · Manage subscriptions", "/admin · Open admin tools"]
    await update.message.reply_text("\n".join(lines), parse_mode=ParseMode.HTML)


async def cmd_me(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await user_accounts(update, context, 0)


async def cmd_plans(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await user_buy(update, context)


async def cmd_wallet(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await _route_user(update, context, "wal")


async def cmd_support(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user = await get_user_ctx(update)
    if not feat(user, "support"):
        return await screen(update, "Support is currently unavailable in this bot.", kb(nav_row(home_cb="u:home")))
    await user_support(update, context)


async def cmd_find(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not await is_admin(update):
        return await screen(update, "This command is available to admins.", kb(nav_row(home_cb="u:home")))
    query = " ".join(context.args or [])
    if query:
        context.user_data.pop("adm_await", None)
        return await admin_search(update, context, query)
    await admin_find(update, context)


async def cmd_manage(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not await is_admin(update):
        return await user_accounts(update, context)
    await admin_accounts(update, context)


async def cmd_payments(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not await is_admin(update):
        return await cmd_wallet(update, context)
    await _route_admin(update, context, "pay")


async def cmd_restore(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not await is_admin(update):
        return await update.message.reply_text("Not authorized.")
    await update.message.reply_text(
        "📤 Send a <code>autoscript-backup-*.tar.gz</code> file to restore.",
        parse_mode=ParseMode.HTML)


async def cmd_cancel(update: Update, context: ContextTypes.DEFAULT_TYPE):
    context.user_data.pop("awaiting", None)
    context.user_data.pop("adm_await", None)
    context.user_data.pop("order_id", None)
    context.user_data.pop("payment_proof_order", None)
    context.user_data.pop("topup_pending_id", None)
    context.user_data.pop("topup_pending_cents", None)
    await update.message.reply_text("↩️ Cancelled.")


async def cmd_done(update: Update, context: ContextTypes.DEFAULT_TYPE):
    awa = context.user_data.get("adm_await") or ""
    if awa.startswith("bcast:") and await is_admin(update):
        context.user_data.pop("adm_await", None)
        return await update.message.reply_text("✅ Broadcast session closed.")
    await update.message.reply_text("Nothing to finish.")


async def cmd_redeem(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """/redeem CODE — redeem a gift code (GRVPN-…)."""
    args = (context.args or [])
    if args:
        return await _handle_gift_redeem(update, context, args[0], expected_kind="redeem")
    return await user_gift_prompt(update, context)


async def cmd_coupon(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """/coupon CODE — redeem a discount coupon."""
    args = (context.args or [])
    if args:
        return await _handle_gift_redeem(update, context, args[0], expected_kind="coupon")
    return await user_coupon_prompt(update, context)


# ---- Wallet (Points / Money / Prepaid) -----------------------------------
async def user_wallet(update: Update, context: ContextTypes.DEFAULT_TYPE, history: bool = False):
    tg = str(update.effective_user.id)
    try:
        w = as_dict(await agent("GET", f"/bot/wallet/{tg}"))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}",
                            kb(nav_row(home_cb="u:home")))
    total = int(w.get("moneyCents") or 0)
    gifted = int(w.get("moneyGiftedCents") or 0)
    paid = int(w.get("moneyRealCents", total - gifted) or 0)
    sym = h(w.get("currencySymbol") or "$")
    parts = [
        hero("Wallet activity" if history else "Wallet"),
        kv("Available balance", f"<b>{sym}{total / 100:,.2f}</b>"),
        f"\n{kv('Gifted top-up', f'{sym}{gifted / 100:,.2f}', '🎁')}",
        f"\n{kv('Paid top-up', f'{sym}{paid / 100:,.2f}', '💳')}",
        f"\n{kv('Points', h(w.get('points', 0)))}",
        f"\n{kv('Prepaid credits', h(w.get('prepaid', 0)))}",
    ]
    buckets = as_list(w.get("prepaidByPlan"))
    if buckets:
        parts.append(section("📦 Prepaid plans"))
        for b in buckets:
            parts.append(f"\n• <b>{h(b.get('planName',''))}</b> × {b.get('qty',0)}")
    pend = as_dict(w.get("pending"))
    if pend.get("topup") or pend.get("prepaid"):
        parts.append(section("⏳ Pending requests"))
        if pend.get("topup"):
            parts.append(f"\n• {pend['topup']} top-up awaiting admin")
        if pend.get("prepaid"):
            parts.append(f"\n• {pend['prepaid']} Prepaid plan awaiting admin")
    recent = as_list(w.get("recent"))[:12 if history else 1]
    if recent:
        parts.append(section("🕘 Recent"))
        for r in recent:
            track = str(r.get("track") or "")
            delta = int(r.get("delta") or 0)
            if track == "money":
                amt = f"{'+' if delta>=0 else '−'}{sym}{abs(delta)/100:.2f}"
            else:
                amt = f"{'+' if delta>=0 else ''}{delta}"
            if track == "money" and r.get("kind") == "gift" and delta > 0:
                parts.append(f"\n• Gifted top-up {amt}")
            else:
                parts.append(f"\n• {h(track)} {amt} · {h(r.get('kind', ''))}")
    rows = [
        [InlineKeyboardButton("➕ Top up balance", callback_data="u:wtop"),
         InlineKeyboardButton("🎟 Buy prepaid credits", callback_data="u:wpre")],
        [InlineKeyboardButton("💳 Wallet overview" if history else "🧾 Transactions",
                              callback_data="u:wal" if history else "u:wal:history"),
         InlineKeyboardButton("🔄 Refresh balance", callback_data="u:wal")],
    ]
    await screen(update, "".join(parts),
                 kb(*rows, nav_row(home_cb="u:home")))


async def user_wallet_topup_prompt(update: Update, context: ContextTypes.DEFAULT_TYPE):
    context.user_data["awaiting"] = "wallet_topup_amount"
    await update.callback_query.message.reply_text(
        "💰 Enter the top-up amount in <b>USD</b> (e.g. <code>10</code> or <code>25.5</code>).\n"
        "Admin will approve and credit your wallet balance. /cancel to abort.",
        parse_mode=ParseMode.HTML)


async def _handle_wallet_topup_amount(update: Update, context: ContextTypes.DEFAULT_TYPE, txt: str):
    context.user_data.pop("awaiting", None)
    try:
        amt = float(txt.strip().replace(",", "."))
        cents = int(round(amt * 100))
        if cents <= 0: raise ValueError("must be positive")
    except Exception:
        return await update.message.reply_text("❌ Invalid amount. Try again from /start → Wallet.")
    try:
        res = as_dict(await agent("POST", "/bot/wallet/topup-request",
                          json={"telegramId": str(update.effective_user.id),
                                "amountCents": cents, "method": "manual",
                                "note": "via bot"}))
    except Exception as e:
        return await update.message.reply_text(f"❌ {h(_clean_err(e))}", parse_mode=ParseMode.HTML)
    # Require a payment screenshot before we consider the request complete.
    context.user_data["topup_pending_id"] = res.get("id")
    context.user_data["topup_pending_cents"] = cents
    context.user_data["awaiting"] = "topup_proof"
    await update.message.reply_text(
        f"✅ Top-up request <b>#{res.get('id','?')}</b> for <b>${cents/100:.2f}</b> submitted.\n"
        "Now <b>upload the payment screenshot</b> as a photo here. "
        "Add the transaction ID as the photo caption if you have one.\n"
        "⚠️ Without an image your top-up will not be reviewed.",
        parse_mode=ParseMode.HTML)


async def user_wallet_prepaid_pick(update: Update, context: ContextTypes.DEFAULT_TYPE, page: int = 0):
    try:
        catalog = await _catalog(update)
    except PanelError as error:
        return await screen(update, hero("Prepaid plans", h(error)), kb(nav_row(home_cb="u:home", back_cb="u:wal", refresh_cb="u:wpre")))
    active = [p for p in catalog["plans"] if isinstance(p, dict) and p.get("active") and p.get("id")]
    if not active:
        return await screen(update, hero("Prepaid plans", "There are no active plans right now."),
                            kb(nav_row(back_cb="u:wal", home_cb="u:home")))
    pages = (len(active) + CATALOG_PAGE_SIZE - 1) // CATALOG_PAGE_SIZE
    page = max(0, min(page, pages - 1))
    rows = _plan_rows(active, catalog, page, pick="wprep", browse="wpre")
    await screen(update, hero("Prepaid plans", f"Page {page + 1} of {pages}") +
                 "\nSelect a plan to request one credit for your wallet.",
                 kb(*rows, nav_row(back_cb="u:wal", home_cb="u:home")))


async def user_wallet_prepaid_request(update: Update, context: ContextTypes.DEFAULT_TYPE, plan_id: str):
    try:
        res = as_dict(await agent("POST", "/bot/wallet/prepaid-request",
                          json={"telegramId": str(update.effective_user.id),
                                "planId": plan_id, "qty": 1, "note": "via bot"}))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="u:home")))
    await screen(update,
                 f"✅ Prepaid plan request <b>#{res.get('id','?')}</b> for "
                 f"<b>{h(res.get('planName') or plan_id)}</b> submitted.\n"
                 "You'll get a message when admin approves it.",
                 kb(nav_row(back_cb="u:wal", home_cb="u:home")))


async def user_pay_money(update: Update, context: ContextTypes.DEFAULT_TYPE, oid: str, scope: str = "any"):
    try:
        res = as_dict(await agent("POST", "/bot/order/pay-money",
                          json={"telegramId": str(update.effective_user.id),
                                "orderId": oid, "scope": scope}))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="u:home")))
    context.user_data.pop("order_id", None)
    context.user_data.pop("payment_proof_order", None)
    gifted = int(res.get("giftedCents", 0) or 0)
    real   = int(res.get("realCents", 0) or 0)
    if gifted and not real:
        line = f"✅ Paid <b>${gifted/100:.2f}</b> from gifted top-up.\nProvisioning now…"
    elif real and not gifted:
        line = f"✅ Paid <b>${real/100:.2f}</b> from top-up.\nProvisioning now…"
    else:
        line = (f"✅ Paid <b>${(res.get('spentCents',0))/100:.2f}</b> "
                f"(gifted ${gifted/100:.2f} + top-up ${real/100:.2f}).\nProvisioning now…")
    await screen(update, line,
        kb([InlineKeyboardButton("📱 My subscriptions", callback_data="u:me")],
           nav_row(home_cb="u:home")))



async def user_pay_prepaid(update: Update, context: ContextTypes.DEFAULT_TYPE, oid: str):
    try:
        res = as_dict(await agent("POST", "/bot/order/pay-prepaid",
                          json={"telegramId": str(update.effective_user.id), "orderId": oid}))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="u:home")))
    context.user_data.pop("order_id", None)
    context.user_data.pop("payment_proof_order", None)
    await screen(update,
        f"✅ Used <b>{res.get('creditsSpent',1)}</b> Prepaid plan.\nProvisioning now…",
        kb([InlineKeyboardButton("📱 My subscriptions", callback_data="u:me")],
           nav_row(home_cb="u:home")))


async def user_pay_mixed(update: Update, context: ContextTypes.DEFAULT_TYPE, oid: str,
                          money_scope: str = "any"):
    try:
        res = as_dict(await agent("POST", "/bot/order/pay-mixed",
                          json={"telegramId": str(update.effective_user.id), "orderId": oid,
                                "useMoney": True, "usePoints": True,
                                "moneyScope": money_scope}))
    except Exception as e:
        return await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="u:home")))
    context.user_data.pop("order_id", None)
    context.user_data.pop("payment_proof_order", None)
    gifted = int(res.get("giftedCents", 0) or 0)
    real   = int(res.get("realCents", 0) or 0)
    money  = int(res.get("spentCents", 0) or 0)
    pts    = int(res.get("pointsSpent", 0) or 0)
    parts = []
    if gifted: parts.append(f"gifted ${gifted/100:.2f}")
    if real:   parts.append(f"top-up ${real/100:.2f}")
    if pts:    parts.append(f"{pts} pts")
    breakdown = " + ".join(parts) if parts else f"${money/100:.2f}"
    await screen(update,
        f"✅ Paid using <b>{breakdown}</b>.\nProvisioning now…",
        kb([InlineKeyboardButton("📱 My subscriptions", callback_data="u:me")],
           nav_row(home_cb="u:home")))


async def user_pay_cash(update: Update, context: ContextTypes.DEFAULT_TYPE, oid: str):
    """Re-send the payment instructions + QR and put the bot in
    'awaiting screenshot' mode for this order — no wallet debit."""
    order = context.user_data.get("order_cache") or {}
    if str(order.get("orderId")) != str(oid):
        return await screen(update, "This checkout has expired. Open Plans to start again.",
                            kb([InlineKeyboardButton("Browse plans", callback_data="u:buy")], nav_row(home_cb="u:home")))
    context.user_data["order_id"] = oid
    context.user_data["payment_proof_order"] = oid
    sym = order.get("symbol") or "$"
    amt = (order.get("amountUserCents") or 0) / 100
    cur = order.get("currency") or "USD"
    text = (
        f"<b>Pay for your plan</b>\nOrder <code>{h(oid)}</code>\n\n"
        f"1. Pay <b>{h(sym)}{amt:.2f} {h(cur)}</b> using these details.\n"
        f"{h(order.get('instructions','') or 'Pay using the details from admin.')}\n\n"
        "2. Send your payment screenshot as a photo in this chat.\n"
        "3. We’ll message you when your payment has been reviewed."
    )
    markup = InlineKeyboardMarkup([[InlineKeyboardButton("🏠 Home", callback_data="u:home")]])
    qr = order.get("qrUrl")
    chat_id = update.effective_chat.id if update.effective_chat else update.effective_user.id
    if qr and qr.startswith("http"):
        try:
            await context.bot.send_photo(chat_id, qr, caption=text, parse_mode=ParseMode.HTML, reply_markup=markup)
            return
        except TelegramError:
            pass
    await context.bot.send_message(chat_id, text, parse_mode=ParseMode.HTML, reply_markup=markup)



async def on_button(update: Update, context: ContextTypes.DEFAULT_TYPE):
    q = update.callback_query
    if q is None:
        return
    try:
        await q.answer()
    except BadRequest:
        pass
    data = q.data or ""
    try:
        # legacy home shortcut
        if data in ("home", "u:home"):
            return await user_home(update, context)
        if data == "u:noop" or data == "a:noop":
            return
        if data.startswith("u:"):
            return await _route_user(update, context, data[2:])
        if data.startswith("a:"):
            if not await is_admin(update):
                return await screen(update, "Not authorized.", None)
            return await _route_admin(update, context, data[2:])
    except Exception as e:
        log.exception("callback failed")
        try:
            await screen(update, f"❌ {h(_clean_err(e))}", kb(nav_row(home_cb="u:home")))
        except Exception:
            pass


# Callback prefixes that belong to the reseller/payment side of the bot.
# In Basic edition these are unavailable to normal users; admins are unaffected
# and the underlying screens/handlers all stay in the codebase.
_ADV_ONLY_USER_CB = (
    "buy", "buy:", "plan:", "buyp:", "buyfor:", "btr:", "btd", "bpt:", "bpn:",
    "pts:", "pmix:", "pmxr:", "pmxg:", "pcash:", "pm:", "pmg:", "pmr:", "pp:",
    "wal", "wal:", "wtop", "wpre", "wpre:", "wprep:", "cur:", "ref", "gift", "coup",
    "trial", "trial:", "sup", "sup:",
)


def _is_advanced_cb(rest: str) -> bool:
    return any(rest == p or (p.endswith(":") and rest.startswith(p)) for p in _ADV_ONLY_USER_CB)


async def _route_user(update: Update, context: ContextTypes.DEFAULT_TYPE, rest: str):
    await refresh_edition()
    if edition_basic() and _is_advanced_cb(rest) and not await is_admin(update):
        context.user_data.pop("awaiting", None)
        return await screen(update,
            "🚫 <b>Not available</b>\n\n"
            "<i>This option isn't available on this panel. "
            "Please contact your administrator.</i>",
            kb(nav_row(home_cb="u:home")))
    if rest == "home":       return await user_home(update, context)
    if rest in _USER_SECTIONS:
        return await user_section(update, context, rest)

    if rest == "dash":       return await user_dashboard(update, context)
    appeal = re.fullmatch(r"pa:(pay-[A-Za-z0-9_-]{1,32})", rest)
    if appeal:
        if not update.effective_chat or update.effective_chat.type != "private":
            return await screen(update, "🔒 Submit your appeal in a private chat with the bot.")
        try:
            result = as_dict(await agent("POST", f"/bot/purchased-accounts/{appeal[1]}/appeal",
                                         json={"telegramId": str(update.effective_user.id)}))
        except Exception as exc:
            return await screen(update, hero("📩 Subscription appeal", h(_clean_err(exc))), kb(nav_row(home_cb="u:home")))
        message = "Your appeal is already with the admins." if result.get("alreadySubmitted") else "Your appeal has been sent to the admins for review."
        return await screen(update, hero("📩 Subscription appeal", message), kb(nav_row(home_cb="u:home")))
    if rest.startswith("usage:"):
        return await user_usage(update, context, rest.split(":", 1)[1])
    if rest == "me":         return await user_accounts(update, context, 0)
    if rest.startswith("mep:"):
        return await user_accounts(update, context, int(rest.split(":", 1)[1]))
    if rest.startswith("acc:"):
        return await user_account_detail(update, context, rest.split(":", 1)[1])
    if rest.startswith("qr:"):
        return await user_account_qr(update, context, rest.split(":", 1)[1])
    if rest.startswith("cp:"):
        return await user_account_copy(update, context, rest.split(":", 1)[1])
    if rest.startswith("dl:"):
        return await user_account_download(update, context, rest.split(":", 1)[1])
    if rest.startswith("hi:"):
        return await user_account_history(update, context, rest.split(":", 1)[1])
    if rest.startswith("rst!:") or rest.startswith("rst:"):
        aid = rest.split(":", 1)[1]
        return await screen(update, "🚫 Only admins can reset traffic. Please contact support.",
                            kb(nav_row(home_cb="u:home", back_cb=f"u:acc:{aid}")))
    if rest.startswith("del!:"):
        return await user_account_delete(update, context, rest.split(":", 1)[1], True)
    if rest.startswith("delc:"):
        return await user_account_delete(update, context, rest.split(":", 1)[1], False)
    if rest.startswith("cfg:"):
        return await user_config_pick(update, context, rest.split(":", 1)[1])
    if rest.startswith("sct:"):
        _, aid, val = rest.split(":", 2)
        return await user_config_set(update, context, aid, "t", val)
    if rest.startswith("scm:"):
        _, aid, val = rest.split(":", 2)
        return await user_config_set(update, context, aid, "m", val)
    if rest == "trial":      return await user_trial(update, context)
    if rest.startswith("trial:"):
        return await user_trial_create(update, context, rest.split(":", 1)[1])
    if rest == "buy":        return await user_buy(update, context)
    if rest.startswith("fast:"):
        return await user_quick_checkout(update, context, rest.split(":", 1)[1])
    if re.fullmatch(r"buy:[0-9]{1,5}", rest):
        return await user_buy(update, context, int(rest.partition(":")[2]))
    if rest.startswith("plan:"):
        return await user_plan_pick(update, context, rest.split(":", 1)[1])
    if rest.startswith("buyfor:") and rest.count(":") == 2:
        _, plan_id, proto = rest.split(":")
        if as_dict(context.user_data.get("buy")).get("planId") != plan_id:
            return await user_plan_pick(update, context, plan_id)
        return await user_buy_protocol(update, context, proto)
    if rest.startswith("buyp:"):
        return await user_buy_protocol(update, context, rest.split(":", 1)[1])
    if rest.startswith("btr:"):
        return await _buy_toggle_transport(update, context, rest.split(":", 1)[1])
    if rest == "btd":
        return await _buy_transport_done(update, context)
    if rest.startswith("bpt:"):
        return await _buy_set_port(update, context, "tls",  int(rest.split(":", 1)[1] or 0))
    if rest.startswith("bpn:"):

        return await _buy_set_port(update, context, "ntls", int(rest.split(":", 1)[1] or 0))

    if rest.startswith("pts:"):
        return await user_pay_points(update, context, rest.split(":", 1)[1])
    if rest.startswith("pmix:"):
        return await user_pay_mixed(update, context, rest.split(":", 1)[1], "any")
    if rest.startswith("pmxr:"):
        return await user_pay_mixed(update, context, rest.split(":", 1)[1], "real")
    if rest.startswith("pmxg:"):
        return await user_pay_mixed(update, context, rest.split(":", 1)[1], "gifted")
    if rest.startswith("pcash:"):
        return await user_pay_cash(update, context, rest.split(":", 1)[1])
    if rest.startswith("pm:"):
        return await user_pay_money(update, context, rest.split(":", 1)[1], "any")
    if rest.startswith("pmg:"):
        return await user_pay_money(update, context, rest.split(":", 1)[1], "gifted")
    if rest.startswith("pmr:"):
        return await user_pay_money(update, context, rest.split(":", 1)[1], "real")

    if rest.startswith("pp:"):
        return await user_pay_prepaid(update, context, rest.split(":", 1)[1])
    if rest == "wal":        return await user_wallet(update, context)
    if rest == "wal:history": return await user_wallet(update, context, history=True)
    if rest == "wtop":       return await user_wallet_topup_prompt(update, context)
    if rest == "wpre":       return await user_wallet_prepaid_pick(update, context)
    if re.fullmatch(r"wpre:[0-9]{1,5}", rest):
        return await user_wallet_prepaid_pick(update, context, int(rest.partition(":")[2]))
    if rest.startswith("wprep:"):
        return await user_wallet_prepaid_request(update, context, rest.split(":", 1)[1])
    if rest.startswith("cur:"):
        return await user_currency(update, context, rest.split(":", 1)[1])
    if rest == "ref":        return await user_ref(update, context)
    if rest == "prof":       return await user_profile(update, context)
    if rest == "act":        return await user_activity(update, context)
    if rest == "sup":        return await user_support(update, context)
    if rest == "gift":       return await user_gift_prompt(update, context)
    if rest == "coup":       return await user_coupon_prompt(update, context)
    if rest == "sup:new":    return await user_support_new(update, context)
    if rest == "sup:end":    return await user_support_end(update, context)

    if rest.startswith("ipa:"):
        aid = rest.split(":", 1)[1]
        if not await _user_owns(update, aid):
            return await screen(update, "This account is unavailable.", kb(nav_row(home_cb="u:home", back_cb="u:me")))
        try:
            await agent("POST", f"/bot/ip-appeal/{aid}",
                        json={"actor": f"tg:{update.effective_user.id}"})
            try:
                await update.callback_query.edit_message_reply_markup(reply_markup=None)
            except Exception:
                pass
            return await screen(
                update,
                "✅ <b>Appeal submitted.</b>\n\n"
                "An admin has been notified and will review your account. "
                "You'll get a message here once a decision is made.",
                kb(nav_row(home_cb="u:home")))
        except Exception as e:
            return await screen(update, f"❌ {h(_clean_err(e))}",
                                kb(nav_row(home_cb="u:home")))



    if rest.startswith("radm:"):
        try:
            aid = int(rest.split(":", 1)[1])
        except ValueError:
            aid = _LAST_ADMIN_DM.get(update.effective_user.id, 0)
        if not aid:
            return await screen(update, "No recent admin to reply to.",
                                kb(nav_row(home_cb="u:home")))
        context.user_data["awaiting"] = f"reply_admin:{aid}"
        return await update.callback_query.message.reply_text(
            "✏️ Type your reply — text, photo, video, voice, or file — and the admin will get it here.\n"
            "Send /cancel to abort.")


async def _route_admin(update: Update, context: ContextTypes.DEFAULT_TYPE, rest: str):
    if rest.startswith("srep:"):
        target = rest.split(":", 1)[1]
        if not re.fullmatch(r"[0-9]{1,20}", target):
            return await screen(update, "⚠️ Invalid support ticket.")
        context.user_data["adm_await"] = f"support:reply:{target}"
        return await update.callback_query.message.reply_text("✏️ Type your reply to this support ticket.")
    if rest.startswith("sclose:"):
        return await _close_support_ticket(update, rest.split(":", 1)[1])
    if rest == "home":       return await admin_home(update, context)
    if rest == "dash":       return await admin_dash(update, context)
    if rest == "live":       return await admin_live(update, context)
    if rest.startswith("usage:"):
        return await admin_usage(update, context, rest.split(":", 1)[1])
    if rest.startswith("ausg:"):
        parts = rest.split(":")
        aid = parts[1] if len(parts) > 1 else ""
        rc  = parts[2] if len(parts) > 2 else "30d"
        return await admin_account_usage(update, context, aid, rc)
    if rest.startswith("users:"):
        return await admin_users(update, context, int(rest.split(":", 1)[1]))
    if rest.startswith("usr:"):
        return await admin_user_detail(update, context, rest.split(":", 1)[1])
    if rest.startswith("pts:"):
        _, tg, d = rest.split(":"); return await admin_user_points(update, context, tg, int(d))
    if rest.startswith("rtr:"):
        return await admin_user_reset_trial(update, context, rest.split(":", 1)[1])
    if rest.startswith("dm:"):
        return await admin_user_dm(update, context, rest.split(":", 1)[1])
    match = re.fullmatch(r"pb:(\d{1,5})", rest)
    if match:
        return await admin_purchased_accounts(update, min(10000, int(match[1])))
    match = re.fullmatch(r"po:(\d{1,5}):(pay-[A-Za-z0-9_-]{1,32}):(\d{1,3})", rest)
    if match:
        return await admin_purchase_detail(update, int(match[1]), match[2], int(match[3]))
    match = re.fullmatch(r"(pc|pa):(\d{1,5}):(pay-[A-Za-z0-9_-]{1,32}):(hold|resume|suspend|unsuspend|cancel|restore)", rest)
    if match:
        return await admin_purchase_action(update, int(match[2]), match[3], match[4], match[1] == "pa")
    if rest.startswith("accs:"):
        parts = rest.split(":")
        page = int(parts[1]) if len(parts) > 1 and parts[1] else 0
        flt = parts[2] if len(parts) > 2 else "all"
        return await admin_accounts(update, context, page, flt)
    if rest.startswith("acc:"):
        return await admin_account_show(update, context, rest.split(":", 1)[1])
    if rest.startswith("ext:"):
        _, aid, days = rest.split(":"); return await admin_extend(update, context, aid, int(days))
    if rest.startswith("cf:"):
        _, verb, aid = rest.split(":", 2); return await admin_confirm(update, context, verb, aid)
    if rest.startswith("go:"):
        _, verb, aid = rest.split(":", 2); return await admin_go(update, context, verb, aid)
    if rest.startswith("unlk:"):
        return await admin_unlock(update, context, rest.split(":", 1)[1])
    if rest.startswith("uall:"):
        # Kept as a no-op for legacy callback buttons in old messages.
        return await admin_account_show(update, context, rest.split(":")[1],
                                        "🔒 Manage site unlock from the web panel.")
    if rest.startswith("torr:"):
        _, aid, on = rest.split(":"); return await admin_torrent(update, context, aid, int(on))
    if rest.startswith("cfg:"):
        return await admin_send_config(update, context, rest.split(":", 1)[1])
    if rest.startswith("scfg:"):
        return await admin_show_config(update, context, rest.split(":", 1)[1])
    if rest == "find":       return await admin_find(update, context)
    if rest == "new":        return await admin_new(update, context)
    if rest == "new:m":      return await admin_new_manual(update, context)
    if rest.startswith("new:p:"):
        return await admin_new_plan(update, context, rest.split(":", 2)[2])
    if (match := re.fullmatch(r"npc:(\d{1,2})", rest)):
        return await admin_new_plan_choice(update, context, int(match[1]))
    if (match := re.fullmatch(r"new:u:(\d{1,20})", rest)):
        return await admin_new(update, context, match[1])
    if rest.startswith("npt:"):
        return await admin_new_proto_toggle(update, context, rest.split(":", 1)[1])
    if rest == "ntr":
        return await admin_new_toggle_trial(update, context)
    if rest == "npx":
        return await admin_new_proto_continue(update, context)
    if rest.startswith("np:"):
        # legacy single-select fallback
        proto = rest.split(":", 1)[1]
        context.user_data["new_acc_protos"] = [proto]
        return await admin_new_proto_continue(update, context)

    if rest == "new:go":     return await admin_new_go(update, context)
    if rest == "pay":        return await admin_payments(update, context)
    if rest.startswith("pyok:"):
        return await admin_pay_action(update, context, rest.split(":", 1)[1], True)
    if rest.startswith("pyno:"):
        return await admin_pay_action(update, context, rest.split(":", 1)[1], False)
    if rest.startswith("pyrr:"):
        return await admin_pay_reject_ask_reason(update, context, rest.split(":", 1)[1])
    if rest.startswith("pyrn:"):
        return await admin_pay_reject_now(update, context, rest.split(":", 1)[1])
    if rest.startswith("tuok:"):
        return await admin_topup_action(update, context, rest.split(":", 1)[1], True)
    if rest.startswith("tuno:"):
        return await admin_topup_action(update, context, rest.split(":", 1)[1], False)
    if rest.startswith("ppok:"):
        return await admin_prepaid_action(update, context, rest.split(":", 1)[1], True)
    if rest.startswith("ppno:"):
        return await admin_prepaid_action(update, context, rest.split(":", 1)[1], False)
    if rest == "bcast":      return await admin_bcast(update, context)
    if rest.startswith("bs:"):
        return await admin_bcast_seg(update, context, rest.split(":", 1)[1])
    if rest == "srv":        return await admin_server(update, context)
    if rest.startswith("svc:"):
        return await admin_svc_restart(update, context, rest.split(":", 1)[1])
    if rest == "repair":     return await admin_repair(update, context)
    if rest == "logs":       return await admin_logs(update, context)
    if rest == "bk":         return await admin_backup(update, context)
    if rest == "bk:go":      return await admin_backup_now(update, context)
    if rest.startswith("rep:"):
        # Admin tapped Reply on a support ticket -> capture next message as reply.
        target = int(rest.split(":", 1)[1])
        _REPLY_ROUTES[update.effective_user.id] = target
        return await update.callback_query.message.reply_text(
            f"↩️ Type your reply — it will be sent to user <code>{target}</code>.",
            parse_mode=ParseMode.HTML)
    if rest.startswith("smu:"):
        parts = rest.split(":")
        if len(parts) >= 3:
            return await _apply_support_mute(update, context, parts[1], int(parts[2] or 0))



# ────────────────────────── Message handler ────────────────────────────────
async def on_text(update: Update, context: ContextTypes.DEFAULT_TYPE):
    # Admin reply routing takes priority
    admin_id = update.effective_user.id
    if admin_id in _REPLY_ROUTES and await is_admin(update):
        target = _REPLY_ROUTES.pop(admin_id)
        m = update.message
        body = (m.text or m.caption or "").strip()
        try:
            if body:
                await context.bot.send_message(
                    target,
                    f"↩️ <b>Admin reply</b>\n\n{h(body)}",
                    parse_mode=ParseMode.HTML)
            if (m.photo or m.document or m.video or m.voice
                    or m.audio or m.animation or m.sticker):
                if not body:
                    await context.bot.send_message(
                        target, "↩️ <b>Admin reply</b>",
                        parse_mode=ParseMode.HTML)
                await context.bot.copy_message(
                    chat_id=target,
                    from_chat_id=m.chat_id,
                    message_id=m.message_id)
            await m.reply_text(
                "✅ Reply delivered.\n<i>Mute this user if they're spamming:</i>",
                parse_mode=ParseMode.HTML,
                reply_markup=_mute_actions_kb(target))
            await _persist_admin_reply(target, m, source="bot", bot_tag="main")
        except Exception as e:
            await m.reply_text(f"❌ {h(_clean_err(e))}")
        return

    awa = context.user_data.get("adm_await") or ""
    if awa and await is_admin(update):
        txt = (update.message.text or "").strip()
        if awa.startswith("support:reply:") and txt:
            target = awa.rsplit(":", 1)[1]
            sent = as_dict(await agent("POST", "/admin/support/reply", json={"telegramId": target, "text": txt}))
            if sent.get("ok"):
                context.user_data.pop("adm_await", None)
            return await update.message.reply_text(
                "✅ Reply delivered." if sent.get("delivered") else
                "🕒 Reply saved for delivery." if sent.get("ok") else "⚠️ Could not save the reply. Try again."
            )
        if awa == "find":
            context.user_data.pop("adm_await", None)
            return await admin_search(update, context, txt)
        if awa.startswith("bcast:"):
            seg = awa.split(":", 1)[1]
            context.user_data.pop("adm_await", None)
            return await admin_bcast_send(update, context, seg, update.message.text or "")
        if awa.startswith("pay_reject:") or awa.startswith("tu_reject:") or awa.startswith("pp_reject:"):
            kind, rid = awa.split(":", 1)
            context.user_data.pop("adm_await", None)
            reason = "" if txt.lower() in ("/skip", "skip", "-") else txt
            try:
                if kind == "pay_reject":
                    await agent("POST", f"/payments/{rid}/reject",
                                json={"reason": reason} if reason else {})
                    note = "❌ Payment rejected."
                elif kind == "tu_reject":
                    await agent("POST", f"/bot/wallet/topup/{rid}/decide",
                                json={"approve": False,
                                      "note": reason or "Rejected via Telegram",
                                      "actor": f"tg:{update.effective_user.id}"})
                    note = "❌ Top-up rejected."
                else:
                    await agent("POST", f"/bot/wallet/prepaid/{rid}/decide",
                                json={"approve": False,
                                      "note": reason or "Rejected via Telegram",
                                      "actor": f"tg:{update.effective_user.id}"})
                    note = "❌ Prepaid plan rejected."
            except Exception as e:
                return await update.message.reply_text(f"❌ {h(_clean_err(e))}")
            suffix = f"\nReason sent: <i>{h(reason)}</i>" if reason else ""
            return await update.message.reply_text(note + suffix, parse_mode=ParseMode.HTML)

        if awa.startswith("dm:"):
            target = awa.split(":", 1)[1]
            context.user_data.pop("adm_await", None)
            try:
                await _deliver_admin_dm(
                    context,
                    target_user_id=int(target),
                    admin_user_id=update.effective_user.id,
                    src_chat_id=update.message.chat_id,
                    src_msg_id=update.message.message_id,
                )
                return await update.message.reply_text(
                    f"✅ DM sent to <code>{h(target)}</code>. They can reply here.",
                    parse_mode=ParseMode.HTML)
            except Exception as e:
                return await update.message.reply_text(f"❌ {h(_clean_err(e))}")
        if awa == "new:username":
            if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_-]{2,31}", txt):
                return await update.message.reply_text("Invalid username. Try again:")
            context.user_data.setdefault("new_acc", {})["username"] = txt
            context.user_data["adm_await"] = "new:password"
            return await update.message.reply_text("Password (min 6 chars):")
        if awa == "new:password":
            if len(txt) < 6:
                return await update.message.reply_text("Too short. Min 6 chars:")
            context.user_data.setdefault("new_acc", {})["password"] = txt
            if context.user_data["new_acc"].get("planId"):
                context.user_data.pop("adm_await", None)
                return await _admin_confirm_new(update, context)
            context.user_data["adm_await"] = "new:days"
            return await update.message.reply_text("Duration in days (default 30):")
        if awa == "new:days":
            try: context.user_data["new_acc"]["durationDays"] = max(1, int(txt or "30"))
            except ValueError: return await update.message.reply_text("Number please:")
            context.user_data["adm_await"] = "new:quota"
            return await update.message.reply_text("Quota GB (0 = unlimited):")
        if awa == "new:quota":
            try: context.user_data["new_acc"]["quotaGb"] = max(0, int(txt or "0"))
            except ValueError: return await update.message.reply_text("Number please:")
            context.user_data["adm_await"] = "new:iplimit"
            return await update.message.reply_text("IP limit (0 = unlimited):")
        if awa == "new:iplimit":
            try: context.user_data["new_acc"]["ipLimit"] = max(0, int(txt or "0"))
            except ValueError: return await update.message.reply_text("Number please:")
            context.user_data.pop("adm_await", None)
            return await _admin_confirm_new(update, context)

    if await _maybe_user_support_chat(update, context):
        return
    # User-mode input handling
    awaiting = context.user_data.get("awaiting")
    # Quick redeem: any message starting with "grvpn-" is treated as a redeem code.
    _msg = (update.message.text or "").strip()
    if _msg and _msg.lower().startswith("grvpn-") and " " not in _msg:
        context.user_data.pop("awaiting", None)
        return await _handle_gift_redeem(update, context, _msg.upper(), expected_kind="redeem")
    # Guard: if a payment proof is expected, don't discard the pending order/top-up
    # just because the user typed text. Ask again for the image.
    if context.user_data.get("payment_proof_order"):
        return await update.message.reply_text(
            "🖼 Please send a <b>photo</b> of your payment screenshot to complete the order.\n"
            "Use /cancel to abandon this order.",
            parse_mode=ParseMode.HTML)
    if awaiting == "topup_proof" or context.user_data.get("topup_pending_id"):
        return await update.message.reply_text(
            "🖼 Please send a <b>photo</b> of your top-up payment screenshot.\n"
            "Add the transaction ID as the photo caption if you have one.\n"
            "Use /cancel to abandon this top-up.",
            parse_mode=ParseMode.HTML)
    if not awaiting:
        shortcut = " ".join(_msg.lower().split())
        if shortcut in {"buy", "plans", "browse plans", "buy a plan", "renew"}:
            return await cmd_plans(update, context)
        if shortcut in {"my account", "my accounts", "my subscriptions", "manage my subscriptions"}:
            return await cmd_me(update, context)
        if shortcut in {"wallet", "wallet balance", "balance"}:
            return await cmd_wallet(update, context)
        if shortcut in {"support", "get help", "help"}:
            return await cmd_support(update, context)
        if shortcut in {"review payments", "payments"} and await is_admin(update):
            return await cmd_payments(update, context)
        if shortcut.startswith("find ") and await is_admin(update):
            return await admin_search(update, context, _msg.partition(" ")[2])
        return
    txt = (update.message.text or "").strip()
    if isinstance(awaiting, str) and awaiting.startswith("reply_admin:"):
        try:
            aid = int(awaiting.split(":", 1)[1])
        except ValueError:
            aid = 0
        context.user_data.pop("awaiting", None)
        if not aid:
            return await update.message.reply_text("No admin to reply to.")
        return await _relay_admin_reply(update, context, aid)
    if awaiting == "gift":
        context.user_data.pop("awaiting", None)
        return await _handle_gift_redeem(update, context, txt, expected_kind="redeem")
    if awaiting == "coupon":
        context.user_data.pop("awaiting", None)
        return await _handle_gift_redeem(update, context, txt, expected_kind="coupon")
    if awaiting == "wallet_topup_amount":
        return await _handle_wallet_topup_amount(update, context, txt)
    if awaiting == "username":
        if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_-]{2,31}", txt):
            return await update.message.reply_text(
                "Invalid. 3–32 chars: letters, numbers, _ or -. Try again:")
        context.user_data["buy"]["username"] = txt
        proto = (context.user_data.get("buy", {}).get("protocol") or "").lower()
        tokens = {t.strip() for t in proto.split(",") if t.strip()}
        needs_password = bool(tokens & {"ssh", "zivpn"})
        has_xray = bool(tokens & {"vless", "vmess", "trojan", "xray"})
        if needs_password:
            context.user_data["awaiting"] = "password"
            return await update.message.reply_text("Now send the <b>password</b> (min 6 chars).",
                                                   parse_mode=ParseMode.HTML)
        context.user_data["buy"]["password"] = _uuid.uuid4().hex[:12]
        context.user_data.pop("awaiting", None)
        if has_xray:
            return await _buy_pick_tls_port(update, context)
        return await _create_order(update, context)
    if awaiting == "password":
        if len(txt) < 6:
            return await update.message.reply_text("Too short. Min 6 chars. Try again:")
        context.user_data["buy"]["password"] = txt
        context.user_data.pop("awaiting", None)
        proto = (context.user_data.get("buy", {}).get("protocol") or "").lower()
        tokens = {t.strip() for t in proto.split(",") if t.strip()}
        if tokens & {"vless", "vmess", "trojan", "xray"}:
            return await _buy_pick_tls_port(update, context)
        return await _create_order(update, context)




async def _maybe_admin_bcast(update: Update, context: ContextTypes.DEFAULT_TYPE) -> bool:
    """If the admin is mid-broadcast, ship the incoming message and return True.
    The awaiting state is kept active so the admin can send multiple files /
    messages in a row (including albums); it clears on /done or /cancel."""
    awa = context.user_data.get("adm_await") or ""
    if not awa.startswith("bcast:"):
        return False
    if not await is_admin(update):
        return False
    seg = awa.split(":", 1)[1]
    # do NOT pop adm_await — keep the session open for more files
    await _bcast_deliver(update, context, seg)
    return True


async def _maybe_admin_dm(update: Update, context: ContextTypes.DEFAULT_TYPE) -> bool:
    """If the admin is composing a DM (any media), forward the message and return True."""
    awa = context.user_data.get("adm_await") or ""
    if not awa.startswith("dm:"):
        return False
    if not await is_admin(update):
        return False
    target = awa.split(":", 1)[1]
    context.user_data.pop("adm_await", None)
    try:
        await _deliver_admin_dm(
            context,
            target_user_id=int(target),
            admin_user_id=update.effective_user.id,
            src_chat_id=update.message.chat_id,
            src_msg_id=update.message.message_id,
        )
        await update.message.reply_text(
            f"✅ DM sent to <code>{h(target)}</code>. They can reply here.",
            parse_mode=ParseMode.HTML)
    except Exception as e:
        await update.message.reply_text(f"❌ {h(_clean_err(e))}")
    return True


async def _maybe_user_reply_admin(update: Update, context: ContextTypes.DEFAULT_TYPE) -> bool:
    """If the user is composing a reply to an admin, forward any media/text and return True."""
    awaiting = context.user_data.get("awaiting") or ""
    if not (isinstance(awaiting, str) and awaiting.startswith("reply_admin:")):
        return False
    try:
        aid = int(awaiting.split(":", 1)[1])
    except ValueError:
        aid = 0
    context.user_data.pop("awaiting", None)
    if not aid:
        await update.message.reply_text("No admin to reply to.")
        return True
    await _relay_admin_reply(update, context, aid)
    return True


async def on_photo(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if await _maybe_admin_bcast(update, context):
        return
    if await _maybe_admin_dm(update, context):
        return
    if await _maybe_user_support_chat(update, context):
        return
    if await _maybe_user_reply_admin(update, context):
        return
    # Top-up payment proof
    topup_id = context.user_data.get("topup_pending_id")
    if topup_id:
        photo = update.message.photo[-1]
        caption = (update.message.caption or "").strip()
        telegram_id = str(update.effective_user.id)
        try:
            await agent("POST", "/bot/wallet/topup-proof", json={
                "topupId": topup_id, "telegramId": telegram_id, "fileId": photo.file_id, "caption": caption,
            })
        except Exception as exc:
            log.warning("top-up proof submission failed: %s", _clean_err(exc))
            return await update.message.reply_text("⚠️ Screenshot could not be saved. Please send it again.")
        context.user_data.pop("topup_pending_cents", None)
        context.user_data.pop("topup_pending_id", None)
        context.user_data.pop("awaiting", None)
        await update.message.reply_text("✅ Screenshot received. We’ll message you once your top-up is reviewed.")
        details = (
            f"🧾 <b>Top-up proof #{topup_id}</b>\n"
            f"From {h(update.effective_user.full_name)} (<code>{telegram_id}</code>)"
            + (f"\n{h(caption[:350])}" if caption else "")
        )
        controls = kb([
            InlineKeyboardButton("✅ Approve top-up", callback_data=f"a:tuok:{topup_id}"),
            InlineKeyboardButton("❌ Reject", callback_data=f"a:tuno:{topup_id}"),
        ])
        for admin_id in await _admin_chat_ids():
            try:
                await context.bot.send_photo(int(admin_id), photo.file_id, caption=details,
                                             parse_mode=ParseMode.HTML, reply_markup=controls)
            except Exception as exc:
                log.warning("top-up photo notification failed: %s", _clean_err(exc))
        return
    await _submit_order_proof(update, context, update.message.photo[-1].file_id)


async def _submit_order_proof(update: Update, context: ContextTypes.DEFAULT_TYPE, file_id: str):
    order_id = context.user_data.get("payment_proof_order")
    if not order_id:
        return await update.message.reply_text("Open Plans and choose how to pay before sending a payment screenshot.")
    try:
        await agent("POST", "/bot/order/screenshot", timeout=40, json={
            "orderId": order_id,
            "fileId": file_id,
            "telegramId": str(update.effective_user.id),
        })
    except PanelError as error:
        return await update.message.reply_text(f"{error} Your order is still open. You can resend the screenshot.")
    context.user_data.pop("order_id", None)
    context.user_data.pop("payment_proof_order", None)
    await update.message.reply_text(
        "✅ Screenshot received. We’ll message you after review. Once approved, open 📱 My subscriptions to connect.")



async def on_document(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if await _maybe_admin_bcast(update, context):
        return
    if await _maybe_admin_dm(update, context):
        return
    if await _maybe_user_support_chat(update, context):
        return
    if await _maybe_user_reply_admin(update, context):
        return
    if context.user_data.get("payment_proof_order"):
        document = update.message.document
        if document.mime_type not in ("image/jpeg", "image/png", "image/webp"):
            return await update.message.reply_text("Send a JPEG, PNG, or WebP screenshot to submit payment proof.")
        return await _submit_order_proof(update, context, document.file_id)
    if not await is_admin(update):
        return
    doc = update.message.document
    name = (doc.file_name or "").lower()
    if not (name.startswith("autoscript-backup-") and name.endswith(".tar.gz")):
        return await update.message.reply_text(
            "⚠️ Expected <code>autoscript-backup-*.tar.gz</code>.", parse_mode=ParseMode.HTML)
    dest = f"/root/{doc.file_name}"
    await update.message.reply_text("⬇️ Downloading…")
    try:
        tg_file = await context.bot.get_file(doc.file_id)
        await tg_file.download_to_drive(dest)
    except Exception as e:
        return await update.message.reply_text(f"❌ {h(_clean_err(e))}")
    await update.message.reply_text("♻️ Restoring…")
    try:
        await agent("POST", "/bot/admin/backup/restore-from-path", json={"path": dest})
        await update.message.reply_text("✅ Restore complete.")
    except Exception as e:
        await update.message.reply_text(f"❌ {h(_clean_err(e))}")


async def on_admin_media(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Catch video / audio / voice / animation for admin broadcast, admin DM, user reply, or support chat."""
    if await _maybe_admin_bcast(update, context):
        return
    if await _maybe_admin_dm(update, context):
        return
    if await _maybe_user_support_chat(update, context):
        return
    await _maybe_user_reply_admin(update, context)



# ────────────────────────── Admin notifications ────────────────────────────
async def _admin_chat_ids() -> List[str]:
    try:
        s = as_dict(await agent("GET", "/bot"))
        raw = (s.get("adminChatId") or "") + "," + (s.get("adminIds") or "")
    except Exception:
        return []
    ids = []
    for tok in raw.replace(";", ",").split(","):
        t = tok.strip()
        if t and t not in ids:
            ids.append(t)
    return ids


async def _notify_admins(context: ContextTypes.DEFAULT_TYPE, text: str,
                         reply_markup: InlineKeyboardMarkup | None = None):
    # If the admin also configured a log chat and it points to the same chat,
    # the log forwarder already delivers this event — skip the duplicate DM.
    try:
        s = as_dict(await agent("GET", "/bot"))
        log_chat = (s.get("logChatId") or "").strip()
    except Exception:
        log_chat = ""
    for aid in await _admin_chat_ids():
        if log_chat and aid == log_chat:
            continue
        try:
            await context.bot.send_message(int(aid), text, parse_mode=ParseMode.HTML,
                                           disable_web_page_preview=True,
                                           reply_markup=reply_markup)
        except Exception as e:
            log.debug("notify %s failed: %s", aid, e)


async def _notify_account_owner(context: ContextTypes.DEFAULT_TYPE, aid: str, text: str):
    try:
        a = await _fetch_account(aid)
        tg = (a or {}).get("telegramChatId") or (a or {}).get("telegramId")
        if tg:
            await context.bot.send_message(int(tg), text, parse_mode=ParseMode.HTML)
    except Exception as e:
        log.debug("owner notify failed: %s", e)


# ────────────────────────── App bootstrap ─────────────────────────────────
def build_app(token: str, role: str = "main") -> Application:
    app = Application.builder().token(token).build()
    app.bot_data["role"] = role
    if role == "support":
        # Dedicated support bot: minimal surface. Every message becomes a ticket.
        app.add_handler(CommandHandler("start", support_cmd_start))
        app.add_handler(CommandHandler("cancel", support_cmd_cancel))
        app.add_handler(CommandHandler("help", support_cmd_start))
        app.add_handler(CallbackQueryHandler(support_on_callback))
        app.add_handler(MessageHandler(
            (filters.TEXT | filters.PHOTO | filters.Document.ALL
             | filters.VIDEO | filters.AUDIO | filters.VOICE
             | filters.ANIMATION | filters.Sticker.ALL) & ~filters.COMMAND,
            support_on_message))
        app.add_error_handler(on_error)
        return app
    app.add_handler(CommandHandler("start", cmd_start))
    app.add_handler(CommandHandler("me", cmd_me))
    app.add_handler(CommandHandler(["plan", "plans", "buy"], cmd_plans))
    app.add_handler(CommandHandler("wallet", cmd_wallet))
    app.add_handler(CommandHandler("support", cmd_support))
    app.add_handler(CommandHandler("find", cmd_find))
    app.add_handler(CommandHandler("manage", cmd_manage))
    app.add_handler(CommandHandler("payments", cmd_payments))
    app.add_handler(CommandHandler("admin", cmd_admin))
    app.add_handler(CommandHandler("restore", cmd_restore))
    app.add_handler(CommandHandler("cancel", cmd_cancel))
    app.add_handler(CommandHandler("done", cmd_done))
    app.add_handler(CommandHandler("help", cmd_help))
    app.add_handler(CommandHandler("redeem", cmd_redeem))
    app.add_handler(CommandHandler("coupon", cmd_coupon))
    app.add_handler(CallbackQueryHandler(on_button))
    app.add_handler(MessageHandler(filters.PHOTO, on_photo))
    app.add_handler(MessageHandler(filters.Document.ALL, on_document))
    app.add_handler(MessageHandler(
        filters.VIDEO | filters.AUDIO | filters.VOICE | filters.ANIMATION,
        on_admin_media))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, on_text))
    app.add_handler(ChatMemberHandler(on_my_chat_member, ChatMemberHandler.MY_CHAT_MEMBER))
    app.add_handler(TypeHandler(Update, _admin_block_gate), group=-10)
    app.add_error_handler(on_error)
    return app


async def on_my_chat_member(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    """Track groups/channels where the bot is added, promoted, or removed."""
    upd = update.my_chat_member
    if not upd:
        return
    chat = upd.chat
    new_status = (upd.new_chat_member.status or "").lower() if upd.new_chat_member else ""
    try:
        await agent("POST", "/bot/chat-event", json={
            "chatId": str(chat.id),
            "title": chat.title or chat.username or "",
            "chatType": chat.type or "",
            "memberStatus": new_status,
        })
    except Exception as e:
        log.warning("chat-event sync failed for %s: %s", chat.id, e)


# In-process cache of admin-blocked telegram IDs (tg_id -> (expires_epoch, reason))
_ADMIN_BLOCK_CACHE: Dict[str, tuple[float, str]] = {}
_ADMIN_BLOCK_TTL = 30.0

async def _is_admin_blocked(tg_id: str) -> tuple[bool, str]:
    if not tg_id: return False, ""
    now = time.time()
    hit = _ADMIN_BLOCK_CACHE.get(tg_id)
    if hit and hit[0] > now:
        return (hit[1] != "__ok__"), ("" if hit[1] == "__ok__" else hit[1])
    try:
        r = as_dict(await agent("GET", f"/bot/user/{tg_id}/block-status"))
        blocked = bool(r.get("adminBlocked"))
        reason = str(r.get("reason") or "")
        _ADMIN_BLOCK_CACHE[tg_id] = (now + _ADMIN_BLOCK_TTL, reason if blocked else "__ok__")
        return blocked, reason
    except Exception:
        return False, ""


async def _admin_block_gate(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    """Reject every update from admin-blocked users before any handler runs."""
    # Only gate the main bot — support bot has its own surface.
    if context.application.bot_data.get("role", "main") != "main":
        return
    user = update.effective_user
    if not user:
        return
    tg_id = str(user.id)
    blocked, reason = await _is_admin_blocked(tg_id)
    if not blocked:
        return
    try:
        note = f"🚫 <b>Access restricted</b>\nAn administrator has disabled your access to this bot."
        if reason:
            note += f"\nReason: <i>{h(reason)}</i>"
        if update.callback_query:
            try: await update.callback_query.answer("Access restricted", show_alert=True)
            except Exception: pass
        elif update.effective_chat:
            try:
                await context.bot.send_message(update.effective_chat.id, note, parse_mode=ParseMode.HTML)
            except Exception: pass
    finally:
        raise ApplicationHandlerStop



async def on_error(update: object, context: ContextTypes.DEFAULT_TYPE) -> None:
    err = context.error
    log.error("handler error: %s", type(err).__name__)
    try:
        if isinstance(update, Update):
            if update.callback_query:
                try: await update.callback_query.answer("⚠️ Something went wrong", show_alert=False)
                except Exception: pass
                try:
                    await update.callback_query.message.reply_text(
                        f"⚠️ <b>Error</b>\n<code>{h(_clean_err(err))}</code>",
                        parse_mode=ParseMode.HTML)
                except Exception: pass
            elif update.effective_chat:
                await context.bot.send_message(
                    update.effective_chat.id,
                    f"⚠️ <b>Error</b>\n<code>{h(_clean_err(err))}</code>",
                    parse_mode=ParseMode.HTML)
    except Exception as e:
        log.debug("error handler failed: %s", e)



_LOG_EMOJI = {"error": "❌", "warn": "⚠️", "audit": "📝", "info": "ℹ️", "traffic": "📊"}
_LOG_LABEL = {"error": "Error", "warn": "Warning", "audit": "Audit",
              "info": "Info", "traffic": "Traffic"}

async def _log_forwarder(app):
    """Poll /logs and forward new entries to the configured logChatId."""
    last_id = 0
    # Prime: skip existing logs so we only forward events that happen from now on.
    try:
        rows = as_list(await agent("GET", "/logs?limit=1"))
        if rows and isinstance(rows[0], dict):
            try: last_id = int(rows[0].get("id") or 0)
            except Exception: last_id = 0
    except Exception:
        pass
    while True:
        try:
            await asyncio.sleep(15)
            settings = as_dict(await agent("GET", "/bot"))
            chat = (settings.get("logChatId") or "").strip()
            if not chat:
                continue
            rows = as_list(await agent("GET", "/logs?limit=50"))
            # /logs returns newest-first; reverse to send in order
            fresh = []
            for r in rows:
                if not isinstance(r, dict): continue
                try: rid = int(r.get("id") or 0)
                except Exception: rid = 0
                if rid > last_id:
                    fresh.append((rid, r))
            fresh.sort(key=lambda x: x[0])
            for rid, r in fresh[-20:]:  # cap batch size per tick
                level = (r.get("level") or r.get("type") or "info").lower()
                emoji = _LOG_EMOJI.get(level, "•")
                label = _LOG_LABEL.get(level, level.title() or "Log")
                ts = (r.get("ts") or "")[:19].replace("T", " ")
                actor = r.get("actor") or ""
                target = r.get("target") or ""
                action = r.get("action") or ""
                msg = r.get("message") or ""
                header = h(action) if action else label
                lines = [f"{emoji} <b>{header}</b>",
                         f"<i>{emoji} {h(label)}</i>"]
                details: list[str] = []
                if ts:
                    details.append(f"🕒 <code>{h(ts)}</code>")
                if actor:
                    details.append(f"👤 {h(actor)}")
                if target:
                    details.append(f"🎯 <b>{h(target)}</b>")
                if details:
                    lines.append(" · ".join(details))
                if msg:
                    lines.append(f"<pre>{h(msg)}</pre>")
                text = "\n".join(lines)
                try:
                    await app.bot.send_message(chat_id=chat, text=text[:3900], parse_mode=ParseMode.HTML,
                                               disable_web_page_preview=True)
                except Exception as e:
                    log.warning("log-forward send failed: %s", e)
                last_id = max(last_id, rid)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.debug("log-forwarder tick error: %s", e)


def _resolve_token_for(role: str, settings: dict) -> str:
    if role == "support":
        return (settings.get("supportBotToken") or "").strip()
    return (settings.get("token") or "").strip() or (
        os.environ.get("TELEGRAM_BOT_TOKEN") or "").strip()


def _bot_commands(role: str) -> list[BotCommand]:
    if role == "support":
        return [BotCommand("start", "Open support chat"), BotCommand("cancel", "Close support chat")]
    return [
        BotCommand("start", "Open main menu"),
        BotCommand("me", "View your accounts"),
        BotCommand("plans", "Browse VPN plans"),
        BotCommand("wallet", "View wallet balance and top up"),
        BotCommand("support", "Open support chat"),
        BotCommand("redeem", "Redeem a gift code"),
        BotCommand("coupon", "Redeem a coupon"),
        BotCommand("help", "Help and support"),
        BotCommand("cancel", "Cancel the current action"),
    ]


def _role_enabled(role: str, settings: dict) -> bool:
    return bool(settings.get("enabled")) if role == "main" else True


async def _poll_bot(role: str, token: str):
    app = build_app(token, role=role)
    async with app:
        try:
            await app.start()
            await app.updater.start_polling(allowed_updates=[
                "message", "edited_message", "callback_query", "my_chat_member", "chat_member",
            ])
            try:
                await app.bot.set_my_commands(_bot_commands(role), scope=BotCommandScopeDefault())
                await app.bot.set_chat_menu_button(menu_button=MenuButtonCommands())
            except TelegramError as error:
                log.warning("[%s] command setup failed: %s", role, type(error).__name__)
            log_task = asyncio.create_task(_log_forwarder(app)) if role == "main" else None
            try:
                while True:
                    await asyncio.sleep(30)
                    try:
                        settings = as_dict(await agent("GET", "/bot"))
                    except PanelError:
                        continue
                    if _resolve_token_for(role, settings) != token or not _role_enabled(role, settings):
                        return
            finally:
                if log_task is not None:
                    log_task.cancel()
                    await asyncio.gather(log_task, return_exceptions=True)
        finally:
            if app.updater.running:
                await app.updater.stop()
            if app.running:
                await app.stop()


async def _run_bot_role(role: str):
    delay = 3
    while True:
        try:
            settings = as_dict(await agent("GET", "/bot"))
            token = _resolve_token_for(role, settings)
            if not token or not _role_enabled(role, settings):
                delay = 3
                await asyncio.sleep(30)
                continue
            if role == "support" and token == _resolve_token_for("main", settings):
                log.warning("[support] the support bot needs its own token")
                await asyncio.sleep(60)
                continue
            await _poll_bot(role, token)
            delay = 3
        except Exception as error:
            log.warning("[%s] %s; retrying in %ss", role, type(error).__name__, delay)
            await asyncio.sleep(delay)
            delay = min(delay * 2, 60)


async def main():
    global _panel_client
    async with panel_client() as client:
        _panel_client = client
        try:
            await asyncio.gather(_run_bot_role("main"), _run_bot_role("support"))
        finally:
            _panel_client = None


if __name__ == "__main__":
    asyncio.run(main())

