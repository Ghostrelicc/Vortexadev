import { getFeed, FeedSnapshot } from "./node-feed";

type WSFeedSub = (data: Partial<FeedSnapshot>) => void;
const subs = new Set<WSFeedSub>();

let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
let lastSnapRev = 0;

let connected = false;
const statusSubs = new Set<(connected: boolean) => void>();

export function isWSConnected(): boolean {
  return connected;
}

export function onWSStatusChange(cb: (connected: boolean) => void): () => void {
  statusSubs.add(cb);
  return () => statusSubs.delete(cb);
}

function setConnected(v: boolean) {
  if (connected === v) return;
  connected = v;
  for (const cb of statusSubs) cb(v);
}

export function subscribeWSFeed(cb: WSFeedSub) {
  subs.add(cb);
  if (!socket && !reconnectTimer) {
    connect();
  }
  return () => {
    subs.delete(cb);
    if (subs.size === 0) {
      close();
    }
  };
}

function connect() {
  if (typeof window === "undefined") return;
  
  // Use protocol-relative URL to support both ws:// and wss://
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  // Ensure the WebSocket path matches exactly what the server expects
  const url = `${protocol}//${window.location.host}/api/public/node-heartbeat`;

  
  try {
    socket = new WebSocket(url);
    
    socket.onopen = () => {
      console.log("[ws-feed] connected");
      reconnectAttempts = 0;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      setConnected(true);
    };
    
    socket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.rev && data.rev > lastSnapRev) {
          lastSnapRev = data.rev;
        }
        for (const sub of subs) {
          sub(data);
        }
      } catch (e) {
        console.warn("[ws-feed] parse error:", e);
      }
    };
    
    socket.onclose = () => {
      socket = null;
      setConnected(false);
      if (subs.size > 0) {
        reconnectAttempts++;
        // Capped exponential backoff
        const base = Math.min(2000 * Math.pow(2, reconnectAttempts - 1), 30000);
        // Jitter: ±20%
        const jitter = base * 0.2 * (Math.random() * 2 - 1);
        const delay = Math.max(1000, base + jitter);
        
        console.log(`[ws-feed] disconnected, retrying in ${Math.round(delay/1000)}s (attempt ${reconnectAttempts})`);
        reconnectTimer = setTimeout(connect, delay);
      }
    };
    
    socket.onerror = (e) => {
      // Log failure but don't dump the whole object
      console.warn("[ws-feed] socket connection failed. If you see 426 or 403 in network tab, this is expected behavior forcing polling fallback.");
    };
  } catch (e) {
    reconnectTimer = setTimeout(connect, 10000); // Back off to 10s on hard failure
  }
}

function close() {
  if (socket) {
    socket.close();
    socket = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  setConnected(false);
}

/** Drop the current socket and reconnect immediately (after a network change,
 *  a socket opened over the old route never closes by itself). */
export function reconnectWSFeed(): void {
  if (typeof window === "undefined" || subs.size === 0) return;
  const old = socket;
  socket = null;
  if (old) {
    old.onclose = null;
    try { old.close(); } catch { /* ignore */ }
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectAttempts = 0;
  setConnected(false);
  connect();
}
