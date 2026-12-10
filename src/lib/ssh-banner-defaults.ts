// Default SSH pre-auth banner and post-login server message templates, shared
// by the Protocols page editor.

// Each field on its own line — pre-auth SSH banners collapse HTML, so we rely on
// real newline characters (\n) as separators. Trailing spaces are trimmed so
// lines don't wrap oddly in narrow terminals.
export const SERVER_BANNER_BLOCK = [
  // {SERVER_LINE} renders as "🇮🇹 Italy - Milan - 01": flag + country,
  // the assigned city, and the node's number inside that city.
  "Server:  {SERVER_LINE}",
  "Node:    {SERVER_NODE}",
  "Account: {USERNAME}",
  "Expires: {EXPIRES} ({DAYS_LEFT}d left)",
  "Usage:   {USED_GB} / {QUOTA_GB} GB",
  "Status:  {STATUS}",
].join("\n") + "\n";

// Colourful post-login notice. HTML is used here for the same reason as the
// banner: SSH clients like HTTP Injector render it, so the usage policy can be
// bright and readable instead of a flat grey wall of text.
export const SERVER_MESSAGE_BLOCK = [
  '<span style="color:#334155;">─────────────────────────────</span><br>',
  '<span style="color:#38BDF8;font-size:14px;"><b>👋 Welcome {USERNAME}</b></span><br>',
  '<span style="color:#94A3B8;">🌍 {SERVER_LINE}</span><br>',
  '<span style="color:#A78BFA;">⏳ Expires {EXPIRES} · {DAYS_LEFT} days left</span><br>',
  '<span style="color:#F59E0B;">📊 Usage {USED_GB} / {QUOTA_GB} GB</span><br>',
  '<span style="color:#334155;">─────────────────────────────</span><br>',
  '<span style="color:#22D3EE;letter-spacing:2px;"><b>USAGE POLICY</b></span><br>',
  '<span style="color:#34D399;">👤 ✓ One user per account</span><br>',
  '<span style="color:#34D399;">🔒 ✓ Keep your credentials private</span><br>',
  '<span style="color:#F87171;">🚫 No DDoS or attacks</span><br>',
  '<span style="color:#F87171;">🚫 No hacking or abuse</span><br>',
  '<span style="color:#F87171;">🚫 No spamming</span><br>',
  '<span style="color:#F87171;">🚫 No torrenting</span><br>',
  '<span style="color:#FBBF24;">⚠️ Multiple logins may cause suspension</span><br>',
  '<span style="color:#334155;">─────────────────────────────</span>',
].join("\n");
