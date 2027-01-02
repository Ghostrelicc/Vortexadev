"""HTTPS server exposing /rpc/* to the master.

Security model (Remnawave-inspired, adapted to our stack):

  1. Bearer token per node — issued at install, stored 0600 in
     /etc/default/autoscript-node. Any request missing/mismatching the token
     is dropped at the socket.
  2. HMAC-SHA256 signature over "ts.body" using the shared secret. Rejects
     replayed and tampered requests even if the bearer leaked from a log.
  3. ±5 minute clock-drift window on the timestamp to block replays.
  4. Timing-safe comparison so signature/bearer checks don't leak byte-by-byte.

The two secrets are independent: `bearer` authenticates the caller, `shared_secret`
proves the body wasn't rewritten in flight. An attacker needs both.
"""
from __future__ import annotations
import asyncio
import hmac
import hashlib
import logging
import time
import json
import os
import re
import subprocess
from threading import Lock, Thread
from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from .config import Config
from .services import xray, nginx, ssh, zivpn, performance
from . import handshake
from . import nodecrypto


MAX_SKEW_SEC = 300
_CERT_ISSUE_LOCK = Lock()
_CERT_JOB_LOCK = Lock()
_CERT_JOBS: dict[str, dict] = {}

log = logging.getLogger("autoscript.node.rpc")

# Bug 3: a drifting node clock rejected EVERY signed request with a bare 401,
# which on the panel looked like "the RPC API never responds". Reject loudly
# and say exactly why, so `journalctl -u autoscript-node` names the cause.
_last_skew_log = 0.0


def _reject_skew(delta: int, what: str) -> HTTPException:
    global _last_skew_log
    now = time.time()
    if now - _last_skew_log > 30:
        _last_skew_log = now
        log.error(
            "rejecting RPC (%s): clock skew %ss exceeds +/-%ss - check NTP "
            "(systemctl status systemd-timesyncd / chronyd, timedatectl status)",
            what, delta, MAX_SKEW_SEC,
        )
    return HTTPException(401, f"clock skew {delta}s (max {MAX_SKEW_SEC}s) - check NTP on this node")


def build_app(cfg: Config) -> FastAPI:
    app = FastAPI(title=f"grvpn-node {cfg.node_id}")
    secret = (cfg.shared_secret or "").encode()

    def _check_bearer(bearer: str | None) -> None:
        if not cfg.bearer:
            return
        expected = f"Bearer {cfg.bearer}"
        if not bearer or not hmac.compare_digest(bearer, expected):
            log.error("rejecting RPC: bad bearer token (panel holds a different node secret)")
            raise HTTPException(401, "bad bearer")

    fails: dict[str, list[float]] = {}
    blocked: dict[str, float] = {}

    def _client_ip(req: Request) -> str:
        return req.client.host if req.client else "unknown"

    async def _verify(req: Request, bearer: str | None,
                      ts: str | None, sig: str | None) -> bytes:
        ip = _client_ip(req)
        now = time.time()
        if blocked.get(ip, 0) > now:
            raise HTTPException(429, "too many failed attempts")
        try:
            return await _verify_inner(req, bearer, ts, sig)
        except HTTPException as e:
            if e.status_code == 401:
                hits = [t for t in fails.get(ip, []) if now - t < 300] + [now]
                fails[ip] = hits
                if len(hits) >= 20:
                    blocked[ip] = now + 900
                    fails.pop(ip, None)
                    log.error("blocking %s for 900s after repeated RPC auth failures", ip)
            raise

    async def _verify_inner(req: Request, bearer: str | None,
                            ts: str | None, sig: str | None) -> bytes:
        _check_bearer(bearer)
        raw = await req.body()
        if secret:
            sig512 = req.headers.get("x-signature-512")
            if not ts or not (sig or sig512):
                raise HTTPException(401, "signature required")
            try:
                delta = abs(int(time.time()) - int(ts))
            except ValueError:
                raise HTTPException(401, "bad timestamp")
            if delta > MAX_SKEW_SEC:
                raise _reject_skew(delta, "POST")
            # HMAC-SHA512 preferred; legacy SHA-256 only until the panel has
            # proven it signs with SHA-512 (see nodecrypto.verify latch).
            if not nodecrypto.verify(secret, f"{ts}.{raw.decode('utf-8', 'ignore')}", sig, sig512):
                log.error("rejecting RPC: bad signature (shared secret mismatch between panel and node, "
                          "or SHA-256-only request after the panel switched to SHA-512)")
                raise HTTPException(401, "bad signature")
        return raw

    # ── request verification as a dependency ───────────────────────────────
    #
    # WHY THIS SHAPE: every RPC handler used to be `async def` and then did its
    # real work (systemctl, useradd, iptables, acme.sh, apt) INLINE on the
    # agent's single event loop. That loop also runs uvicorn *and* the
    # heartbeat / SSH usage reporters, so one blocking call froze the whole
    # agent: the panel saw "rpc doesn't respond" and usage/hourly buckets
    # stopped moving even though the box was healthy and the user was online.
    #
    # Declaring the handlers as plain `def` makes FastAPI run them in its
    # worker threadpool, so bearer+HMAC verification stays on the loop (it
    # needs `await req.body()`) while the blocking work no longer stalls
    # anything else. Do NOT convert these handlers back to `async def`.

    async def _verified_body(
        req: Request,
        authorization: str | None = Header(None),
        x_timestamp: str | None = Header(None),
        x_signature: str | None = Header(None),
    ) -> bytes:
        return await _verify(req, authorization, x_timestamp, x_signature)

    async def _verified_get(
        authorization: str | None = Header(None),
        x_timestamp: str | None = Header(None),
        x_signature: str | None = Header(None),
        x_signature_512: str | None = Header(None),
    ) -> bool:
        _check_bearer(authorization)
        if secret:
            if not x_timestamp or not (x_signature or x_signature_512):
                raise HTTPException(401, "signature required")
            try:
                delta = abs(int(time.time()) - int(x_timestamp))
            except ValueError:
                raise HTTPException(401, "bad timestamp")
            if delta > MAX_SKEW_SEC:
                raise _reject_skew(delta, "GET")
            if not nodecrypto.verify(secret, f"{x_timestamp}.", x_signature, x_signature_512):
                log.error("rejecting RPC: bad signature (shared secret mismatch between panel and node)")
                raise HTTPException(401, "bad signature")
        return True

    @app.get("/rpc/status")
    def status(_ok: bool = Depends(_verified_get)):
        # Bearer + HMAC over the empty body are checked by _verified_get.
        from .version import current as agent_version
        return {
            "nodeId": cfg.node_id,
            "agentVersion": agent_version(),
            "services": {
                "xray": xray.is_up(),
                "nginx": nginx.is_up(),
                "zivpn": zivpn.is_up(),
                "ssh": ssh.is_up(),
            },
        }

    @app.post("/rpc/agent.version")
    async def agent_version_rpc(
        raw: bytes = Depends(_verified_body),
    ):
        """Cheap version probe — the panel calls this after an update to
        confirm the node actually came back on the new build."""
        from .version import current as agent_version
        return {"ok": True, "nodeId": cfg.node_id, "nodeUuid": cfg.node_uuid, "agentVersion": agent_version()}

    # --- Event-driven WebSocket Gateway ---
    class EventState:
        def __init__(self):
            self.sockets = set()
            self.queue = asyncio.Queue()

    events = EventState()

    async def broadcast_worker():
        while True:
            msg = await events.queue.get()
            data = json.dumps(msg)
            dead = []
            for ws in events.sockets:
                try:
                    await ws.send_text(data)
                except Exception:
                    dead.append(ws)
            for ws in dead:
                events.sockets.discard(ws)
            events.queue.task_done()
            # Yield to other tasks for responsiveness
            await asyncio.sleep(0.01)

    asyncio.create_task(broadcast_worker())

    def push_event(kind: str, **fields):
        msg = {"kind": kind, "ts": int(time.time() * 1000), **fields}
        events.queue.put_nowait(msg)
        # B. Outbound webhook (fire-and-forget)
        try:
            from .webhook import dispatcher as wh
            asyncio.create_task(wh.push(kind, **fields))
        except Exception:
            pass

    # Inject push_event into service-state observers
    from . import heartbeat as hb
    hb.push_event = push_event

    @app.websocket("/rpc/ws")
    async def websocket_endpoint(websocket: WebSocket, authorization: str | None = Header(None)):
        _check_bearer(authorization)
        await websocket.accept()
        
        try:
            # 1. First message must be a signed handshake token
            msg = await websocket.receive_json()
            ts = msg.get("ts")
            sig = msg.get("sig")
            sig512 = msg.get("sig512")

            if secret:
                if not ts or not (sig or sig512):
                    await websocket.close(code=4001, reason="signature required")
                    return
                # HMAC-SHA512 of the timestamp (legacy SHA-256 before latching)
                if not nodecrypto.verify(secret, str(ts), str(sig or ""), str(sig512 or "")):
                    await websocket.close(code=4001, reason="bad signature")
                    return
            
            # 2. Add to broadcast pool
            events.sockets.add(websocket)
            
            # 3. Keep alive and handle disconnect
            while True:
                # We don't expect client messages here, just monitoring
                await websocket.receive_text()
        except WebSocketDisconnect:
            pass
        except Exception:
            try: await websocket.close()
            except: pass
        finally:
            events.sockets.discard(websocket)



    @app.post("/rpc/sessions.kick")
    def sessions_kick(raw: bytes = Depends(_verified_body)):
        import ipaddress
        from . import heartbeat, sessions
        from .services import sshsess

        try:
            body = json.loads(raw or b"{}")
            address = ipaddress.ip_address(str(body["ip"]))
            address = getattr(address, "ipv4_mapped", None) or address
            account_id = str(body["accountId"])
            protocol = str(body["protocol"])
            if address.is_loopback or address.is_unspecified or not account_id:
                raise ValueError()
        except (KeyError, TypeError, ValueError):
            raise HTTPException(400, "Invalid session identity")
        plane = "ssh" if protocol == "ssh" else "xray" if protocol in {"vless", "vmess", "trojan"} else ""
        users = heartbeat._load_user_set().get(plane) or []
        target = next((row for row in users if row.get("accountId") == account_id), None)
        if not target:
            raise HTTPException(404, "Account is not assigned to this node")
        try:
            count = (sshsess.kill(str(target.get("username") or ""), str(address))
                     if plane == "ssh" else sessions.kick_xray(account_id, str(address)))
        except (OSError, subprocess.SubprocessError):
            raise HTTPException(503, "Could not inspect or close the client socket")
        return {"ok": True, "disconnected": count}


    @app.post("/rpc/users.apply")
    def users_apply(raw: bytes = Depends(_verified_body)):
        from . import heartbeat as _hb
        with _hb._enforce_lock:
            return _users_apply_locked(raw)

    def _users_apply_locked(raw: bytes):
        import json
        body = json.loads(raw or b"{}")
        from .services import enforce, system_policy
        policy = body.get("policy") or {}
        all_users = (list(body.get("xray") or []) + list(body.get("ssh") or [])
                     + list(body.get("zivpn") or []))
        # WireGuard/AmneziaWG peers are applied and shaped by services.wg on
        # their own interfaces; they stay out of the mark/policy/WARP helpers.
        wg_users = list(body.get("wireguard") or [])
        # Telegram MTProto proxy users: own listener, metered per user.
        mtp_users = list(body.get("mtproto") or [])
        # Direct panel pushes must perform the same ledger preparation as a
        # heartbeat-delivered user set. Without this, accountId quota state and
        # admin reset watermarks remained stale until a later heartbeat.
        try:
            enforce.set_account_map(all_users + wg_users + mtp_users)
            enforce.apply_resets(all_users + wg_users + mtp_users)
        except Exception:
            pass
        # Local expiry / quota cutoff — the node no longer waits for the panel.
        x_ok, x_bad = enforce.filter_active(body.get("xray") or [])
        s_ok, s_bad = enforce.filter_active(body.get("ssh") or [])
        z_ok, z_bad = enforce.filter_active(body.get("zivpn") or [])
        w_ok, w_bad = enforce.filter_active(wg_users)
        m_ok, m_bad = enforce.filter_active(mtp_users)
        blocked = {**x_bad, **s_bad, **z_bad, **w_bad, **m_bad}
        try:
            enforce.publish_gate(all_users, blocked)
            if blocked:
                xray.drop_users(list(blocked), all_users)
        except Exception:
            pass

        try:
            performance.apply()
        except Exception:
            pass
        # Each plane is applied independently: one plane blowing up must not
        # stop the other two, and — critically — the failure has to reach the
        # panel instead of being logged on the box and answered with ok:true.
        errors: list[str] = []
        failed_ssh: list[str] = []
        failed_zivpn: list[str] = []
        zivpn_error = ""
        try:
            xray.apply_users(x_ok, policy)
        except Exception as e:  # noqa: BLE001
            errors.append("xray: %s" % e)
        try:
            failed_ssh = sorted({str(n) for n in (ssh.apply_users(s_ok, blocked) or [])})
        except Exception as e:  # noqa: BLE001
            errors.append("ssh: %s" % e)
        try:
            zivpn.apply_users(z_ok, policy)
        except Exception as e:
            zivpn_error = "zivpn: %s" % e
            failed_zivpn = sorted({str(u["username"]) for u in z_ok if u.get("username")})
            if not failed_zivpn:
                errors.append(zivpn_error)
        try:
            from .services import wg as wg_svc
            wg_svc.apply_users(w_ok, policy)
        except Exception as e:  # noqa: BLE001
            errors.append("wireguard: %s" % e)
        try:
            from .services import mtproto as mtp_svc
            mtp_svc.apply_users(m_ok, policy)
        except Exception as e:  # noqa: BLE001
            errors.append("mtproto: %s" % e)
        # Ports / DNS / DoH / torrent / outbound for the SSH + ZIVPN planes.
        try:
            system_policy.apply(policy, all_users)
        except Exception:
            pass
        try:
            from .services import limits
            limits.set_users(all_users)
        except Exception:
            pass
        # A direct RPC push and a heartbeat-delivered push must leave exactly
        # the same state behind. Previously only the heartbeat path pruned the
        # cumulative ledger, and the RPC path never acknowledged usersRev.
        from .services import warp
        failed_routes = warp.pending_ssh_routes(s_ok, policy, failed_ssh)
        details = [zivpn_error] if failed_zivpn else []
        if failed_ssh:
            details.append("SSH accounts not created: " + ", ".join(failed_ssh))
        if failed_routes:
            details.append("SSH WARP route not verified: " + ", ".join(failed_routes))
        failed_ssh = sorted(set(failed_ssh) | set(failed_routes))

        failed = {plane: names for plane, names in (("ssh", failed_ssh), ("zivpn", failed_zivpn)) if names}
        # `ok` reflects per-account failures too, but `error` must stay empty
        # when only individual accounts failed: a non-empty top-level error made
        # the panel treat the whole push as failed instead of partial.
        acked = False
        try:
            from . import heartbeat as heartbeat_state
            heartbeat_state._prune_user_ledger(all_users + wg_users + mtp_users)
            pushed_rev = str(body.get("usersRev") or "")
            # forceBlock-only heartbeats reapply this cache. Keep it aligned
            # with the direct push so they cannot restore the previous users
            # or speed limits before the next full heartbeat sync.
            heartbeat_state._last_user_set[0] = body
            # Persist it and record the verdict this apply was built from,
            # so the timed re-enforcement loop (and a restarted agent) can
            # keep checking expiry / quota without waiting for a push.
            heartbeat_state._save_user_set(body)
            heartbeat_state._last_blocked[0] = dict(blocked)
            # A failed plane must not be acknowledged. Otherwise the panel and
            # heartbeat both believe this revision is installed and never
            # retry the missing Linux account after a transient OS error.
            # Individual SSH accounts the OS refused do not block the revision:
            # they are reported per account and retried by the heartbeat timer.
            if pushed_rev and not errors:
                heartbeat_state._users_failed[0] = failed
                heartbeat_state._users_failed_retry_at[0] = time.time() + heartbeat_state.USERS_FAILED_RETRY_S
                acked = True
                heartbeat_state._users_rev[0] = pushed_rev
                heartbeat_state.USERS_REV_FILE.parent.mkdir(parents=True, exist_ok=True)
                heartbeat_state.USERS_REV_FILE.write_text(pushed_rev)
        except Exception as e:
            print("[warn] direct user-set state sync failed: %s" % e, flush=True)
        return {
            "ok": not errors and not failed,
            "error": "; ".join(errors),
            "failedDetail": "; ".join(details),
            # Whole-plane failures only; per-account failures travel in `failed`
            # so the panel can confirm every other account of this revision.
            "errors": errors,
            "failed": failed,
            "acked": acked,
            "applied": {"xray": len(x_ok), "ssh": len(s_ok) - len(failed_ssh), "zivpn": len(z_ok) - len(failed_zivpn),
                        "wireguard": len(w_ok), "mtproto": len(m_ok)},
            "blocked": blocked,
            "usersRev": str(body.get("usersRev") or ""),
        }



    @app.post("/rpc/iplimit.clear_bans")
    def iplimit_clear_bans(raw: bytes = Depends(_verified_body)):
        """Remove timed device-ban firewall rules for one account/IP.

        This is deliberately a node RPC rather than a panel-only bookkeeping
        operation: the kernel rule lives here and must disappear when an
        administrator presses Unban.
        """
        body = json.loads(raw or b"{}")
        name = str(body.get("user") or "").strip()
        ip = body.get("ip")
        if not name:
            raise HTTPException(400, "user required")
        if ip is not None:
            ip = str(ip).strip() or None
        from .services import limits
        return {"ok": True, "removed": limits.clear_bans_for(name, ip)}

    @app.post("/rpc/traffic.reset")
    def traffic_reset(raw: bytes = Depends(_verified_body)):
        """Zero this node's lifetime VPN ledger (clears phantom usage recorded
        before real per-user accounting was available)."""
        from . import heartbeat as hb
        hb.reset_vpn_totals()
        return {"ok": True, "nodeId": cfg.node_id, "rxBytes": 0, "txBytes": 0}

    @app.post("/rpc/xray.version")
    def xray_version(raw: bytes = Depends(_verified_body)):
        """Current Xray-core version on this node + recent releases so the
        panel can offer an upgrade / downgrade list."""
        import json
        body = json.loads(raw or b"{}")
        out = {"ok": True, "nodeId": cfg.node_id, "version": xray.version()}
        if body.get("withReleases"):
            out["releases"] = xray.list_versions(int(body.get("limit") or 30))
        return out

    @app.post("/rpc/xray.install")
    def xray_install(raw: bytes = Depends(_verified_body)):
        """Pin this node's Xray-core to a specific release (up or down)."""
        import json
        body = json.loads(raw or b"{}")
        res = xray.install_version(str(body.get("version") or ""))
        res["nodeId"] = cfg.node_id
        return res

    @app.post("/rpc/xray.vlessenc")
    def xray_vlessenc(raw: bytes = Depends(_verified_body)):
        """Generate VLESS Encryption client/server tokens with this node's Xray."""
        out = xray.vlessenc()
        out["nodeId"] = cfg.node_id
        return out

    @app.post("/rpc/xray.asset_chunk")
    def xray_asset_chunk(raw: bytes = Depends(_verified_body)):
        from .services import xray_assets

        if len(raw) > 270_000:
            return {"ok": False, "error": "File chunk is too large"}
        try:
            return xray_assets.upload(json.loads(raw))
        except (ValueError, OSError) as error:
            return {"ok": False, "error": str(error)[:700]}

    @app.post("/rpc/xray.profile_check")
    def xray_profile_check(raw: bytes = Depends(_verified_body)):
        if len(raw) > 20_000:
            return {"ok": False, "error": "Profile is too large"}
        body = json.loads(raw)
        if not isinstance(body, dict):
            return {"ok": False, "error": "Invalid profile check"}
        return xray.profile_check(body)


    @app.post("/rpc/xray.profile_keys")
    def xray_profile_keys(raw: bytes = Depends(_verified_body)):
        import json
        body = json.loads(raw or b"{}")
        if not isinstance(body, dict):
            return {"ok": False, "error": "Invalid key request"}
        return xray.generate_profile_keys(str(body.get("kind") or ""), str(body.get("publicName") or ""))


    @app.post("/rpc/logs.purge")
    def logs_purge(raw: bytes = Depends(_verified_body)):
        """Wipe every log this node keeps (journal, nginx, xray, auth)."""
        import json
        body = json.loads(raw or b"{}")
        from .services import logclean
        logclean.configure()
        res = logclean.purge(deep=bool(body.get("deep")))
        res["nodeId"] = cfg.node_id
        return res

    @app.post("/rpc/firewall.apply")
    def firewall_apply(raw: bytes = Depends(_verified_body)):
        """Live-reconcile the control-plane allowlist (was install-time only)."""
        import json
        body = json.loads(raw or b"{}")
        from .services import system_policy
        res = system_policy.apply_panel_allowlist(
            int(body.get("port") or cfg.agent_port or 0),
            list(body.get("allowedPanelIps") or []),
        )
        res["nodeId"] = cfg.node_id
        return res

    @app.post("/rpc/system.tune")
    def system_tune(raw: bytes = Depends(_verified_body)):
        """Re-apply BBR + the network/file-handle tuning without a reinstall."""
        import json
        import subprocess
        body = json.loads(raw or b"{}")
        bbr = body.get("bbr")
        cc = "bbr" if (bbr is None or bbr) else "cubic"
        script = (
            "modprobe tcp_bbr 2>/dev/null || true; "
            "sed -i '/^net\\.ipv4\\.tcp_notsent_lowat[[:space:]]*=.*/d' /etc/sysctl.d/99-autoscript-node.conf 2>/dev/null || true; "
            f"sysctl -w net.ipv4.tcp_congestion_control={cc} >/dev/null 2>&1; "
            "sysctl -w net.core.default_qdisc=fq >/dev/null 2>&1; "
            "sysctl -w net.ipv4.tcp_slow_start_after_idle=0 >/dev/null 2>&1; "
            "sysctl -w net.ipv4.tcp_mtu_probing=1 >/dev/null 2>&1; "
            "sysctl -w net.ipv4.tcp_adv_win_scale=1 >/dev/null 2>&1; "
            "sysctl -w net.ipv4.tcp_moderate_rcvbuf=1 >/dev/null 2>&1; "
            "sysctl -w net.ipv4.tcp_timestamps=1 >/dev/null 2>&1; "
            "sysctl --system >/dev/null 2>&1 || true; "
            "sysctl -n net.ipv4.tcp_congestion_control"
        )
        try:
            r = subprocess.run(["bash", "-lc", script], capture_output=True, text=True, timeout=30)
            active = (r.stdout or "").strip().splitlines()[-1:] or [""]
        except Exception as e:
            return {"ok": False, "nodeId": cfg.node_id, "error": str(e)}
        return {"ok": True, "nodeId": cfg.node_id, "congestion": active[0]}

    @app.post("/rpc/backup.snapshot")
    def backup_snapshot(raw: bytes = Depends(_verified_body)):
        """Return this node's restorable state so the panel can archive it
        alongside its own backups (no secrets: bearer/keys are excluded)."""
        import json
        import pathlib
        out: dict = {"nodeId": cfg.node_id, "ok": True, "files": {}}
        for label, path in (
            ("xray", "/usr/local/etc/xray/config.json"),
            ("zivpn", "/etc/zivpn/config.json"),
            ("users.rev", "/var/lib/autoscript-node/users.rev"),
            ("quota", "/var/lib/autoscript-node/quota.json"),
            ("vpn-traffic", "/var/lib/autoscript-node/vpn-traffic.json"),
        ):
            try:
                text = pathlib.Path(path).read_text()
                out["files"][label] = text[:400_000]
            except Exception:
                continue
        out["accounts"] = sorted(
            p.name for p in pathlib.Path("/home").glob("*") if p.is_dir()
        )
        out["size"] = len(json.dumps(out))
        return out

    @app.post("/rpc/service.restart")

    def service_restart(raw: bytes = Depends(_verified_body)):
        import json
        body = json.loads(raw or b"{}")
        name = body.get("service", "")
        {"xray": xray.restart, "nginx": nginx.restart, "zivpn": zivpn.restart, "ssh": ssh.restart}.get(
            name, lambda: None
        )()
        return {"ok": True, "restarted": name}

    @app.post("/rpc/logs")
    async def logs(
        raw: bytes = Depends(_verified_body),
    ):
        """Return recent logs for the VPN stack so the panel can show them
        without an SSH session. Read-only: journalctl tails + the certificate
        issuance log written by the installer."""
        import asyncio
        import json
        import subprocess
        body = json.loads(raw or b"{}")
        want = body.get("units") or ["xray", "zivpn", "nginx", "ssh", "autoscript-node"]
        lines = max(5, min(200, int(body.get("lines") or 60)))
        out: dict[str, str] = {}

        # journalctl used to run sequentially with a 6s timeout each, inside the
        # async handler: six units could block the whole agent event loop for
        # ~36s, well past the panel's RPC deadline, so the card only ever showed
        # "TimeoutError: timed out". Fan the tails out to worker threads with a
        # short per-unit timeout and a hard overall budget, and always answer
        # with whatever completed instead of hanging.
        def tail(unit: str) -> str:
            try:
                r = subprocess.run(
                    ["journalctl", "-u", unit, "-n", str(lines), "--no-pager", "--output", "short-iso"],
                    capture_output=True, text=True, timeout=2.5,
                )
                return (r.stdout or r.stderr or "").strip() or "no entries"
            except Exception as e:  # unit missing / journald unavailable
                return f"unavailable: {e}"

        units = [
            u for u in want
            if isinstance(u, str) and u.replace("-", "").replace("_", "").isalnum()
        ][:8]
        tasks = {u: asyncio.create_task(asyncio.to_thread(tail, u)) for u in units}
        if tasks:
            # Hard budget well inside the panel's 20 s RPC deadline, so the
            # card always gets a body (partial beats "timed out").
            done, pending = await asyncio.wait(tasks.values(), timeout=5)
            for p in pending:
                p.cancel()
            for unit, t in tasks.items():
                if t in done and not t.cancelled():
                    try:
                        out[unit] = t.result()
                    except Exception as e:  # noqa: BLE001
                        out[unit] = f"unavailable: {e}"
                else:
                    out[unit] = "unavailable: journal read timed out"
        try:
            with open("/var/log/autoscript/cert.log", "r", encoding="utf-8", errors="ignore") as f:
                out["certificate"] = "".join(f.readlines()[-lines:]).strip() or "no entries"
        except Exception:
            pass
        return {"ok": True, "nodeId": cfg.node_id, "logs": out}


    @app.post("/rpc/cert.issue")
    def cert_issue(raw: bytes = Depends(_verified_body)):
        body = json.loads(raw or b"{}")
        if not isinstance(body, dict):
            return {"ok": False, "error": "Invalid certificate request"}
        if "jobId" in body:
            job_id = body["jobId"]
            with _CERT_JOB_LOCK:
                job = _CERT_JOBS.get(job_id) if isinstance(job_id, str) else None
                if not job:
                    return {"ok": False, "error": "Certificate job is no longer available"}
                return job["result"] or {"ok": True, "pending": True, "jobId": job_id}
        if body.get("background") is not True:
            return issue_certificate(raw)
        request = {key: body[key] for key in ("domains", "remove") if key in body}
        with _CERT_JOB_LOCK:
            pending = next(((job_id, job) for job_id, job in _CERT_JOBS.items() if job["result"] is None), None)
            if pending:
                job_id, job = pending
                return {"ok": True, "pending": True, "jobId": job_id, "differentRequest": job["request"] != request}
            while len(_CERT_JOBS) >= 8:
                _CERT_JOBS.pop(next(iter(_CERT_JOBS)))
            job_id = os.urandom(12).hex()
            _CERT_JOBS[job_id] = {"request": request, "result": None}

        def worker():
            try:
                result = issue_certificate(json.dumps(request).encode())
            except Exception:
                log.exception("Certificate job failed")
                result = {"ok": False, "error": "Certificate job failed on the node"}
            with _CERT_JOB_LOCK:
                _CERT_JOBS[job_id]["result"] = result

        Thread(target=worker, daemon=True, name="node-cert-issue").start()
        return {"ok": True, "pending": True, "jobId": job_id}

    def issue_certificate(raw: bytes):
        import re
        import ssl
        from pathlib import Path
        from .services import cert_health, svcoff

        body = json.loads(raw or b"{}")
        requested = body.get("domains")
        removed = body.get("remove", [])
        if not isinstance(requested, list) or not isinstance(removed, list) or len(requested) + len(removed) > 100:
            return {"ok": False, "error": "Invalid certificate domain list"}
        pattern = re.compile(r"(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
        if any(not isinstance(d, str) or not pattern.fullmatch(d.strip().lower()) for d in requested + removed):
            return {"ok": False, "error": "Invalid certificate hostname"}
        if not _CERT_ISSUE_LOCK.acquire(blocking=False):
            return {"ok": False, "error": "Certificate issuance is already running"}

        env = Path("/etc/default/autoscript-node")
        chain = Path("/etc/autoscript/tls/fullchain.pem")
        key = chain.with_name("privkey.pem")
        configs = (Path("/etc/nginx/conf.d/grvpn-node.conf"), Path("/usr/local/etc/xray/config.json"))
        renderer = Path("/opt/autoscript-node/render-config.sh")
        acme = "/root/.acme.sh/acme.sh"
        challenge_root = Path("/var/www/acme")
        challenge_file = challenge_root / ".well-known" / "acme-challenge" / ("reignovax-" + os.urandom(12).hex())
        challenge_vhost = Path("/etc/nginx/conf.d/reignovax-acme-check.conf")
        staged_challenge = False
        output, restarted = [], []
        saved = {}

        def run(*cmd: str, timeout: int = 20) -> int:
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
            output.append(f"{Path(cmd[0]).name}: {result.returncode}\n{((result.stdout or '') + (result.stderr or '')).strip()[-1400:]}")
            return result.returncode

        def challenge_ready(domain: str) -> bool:
            reply = subprocess.run(
                ["curl", "-fsS", "--noproxy", "*", "--max-time", "2", "--resolve", f"{domain}:80:127.0.0.1",
                 f"http://{domain}/.well-known/acme-challenge/{challenge_file.name}"],
                capture_output=True, text=True, timeout=4, check=False,
            )
            return reply.returncode == 0 and reply.stdout == challenge_file.name

        try:
            if not Path(acme).is_file() or not renderer.is_file():
                raise RuntimeError("ACME client or node renderer is missing. Update or repair the node installation.")
            drop = {d.strip().lower() for d in removed}
            original = env.read_text(encoding="utf-8")
            lines, existing = [], []
            for line in original.splitlines():
                name, _, value = line.partition("=")
                if name.strip() == "SAN_DOMAINS":
                    existing.extend(value.strip().strip('"').strip("'").replace(",", " ").lower().split())
                else:
                    lines.append(line)
            domains = list(dict.fromkeys([d for d in existing if pattern.fullmatch(d) and d not in drop]
                                        + [d.strip().lower() for d in requested]))
            if not domains or len(domains) > 100:
                raise RuntimeError("Certificate needs between 1 and 100 hostnames")
            if run("nginx", "-t") != 0:
                raise RuntimeError("The existing nginx configuration needs repair before issuing a certificate")
            challenge_file.parent.mkdir(parents=True, exist_ok=True)
            challenge_file.write_text(challenge_file.name, encoding="ascii")
            challenge_file.chmod(0o644)
            missing = [name for name in domains if not challenge_ready(name)]
            if missing:
                challenge_vhost.write_text(
                    "server {\nlisten 80;\nlisten [::]:80;\nserver_name " + " ".join(missing) +
                    ";\nlocation ^~ /.well-known/acme-challenge/ { root /var/www/acme; default_type text/plain; }\n"
                    "location / { return 404; }\n}\n", encoding="ascii",
                )
                staged_challenge = True
                if run("nginx", "-t") or run("systemctl", "reload", "nginx"):
                    raise RuntimeError("Could not start the temporary HTTP certificate challenge route.")
                unavailable = [name for name in missing if not challenge_ready(name)]
                if unavailable:
                    raise RuntimeError("Port 80 does not serve the certificate challenge for " + ", ".join(unavailable))
            args = [acme, "--home", "/root/.acme.sh", "--issue", "--server", "letsencrypt", "-w", str(challenge_root), "--keylength", "ec-384"]
            for domain in domains:
                args.extend(("-d", domain))
            if run(*args, timeout=145) not in (0, 2):
                tail = output[-1].splitlines()[-2:]
                raise RuntimeError("Let's Encrypt rejected the HTTP challenge. " + " ".join(tail)[-380:])
            if staged_challenge:
                challenge_vhost.unlink(missing_ok=True)
                if run("systemctl", "reload", "nginx"):
                    raise RuntimeError("Could not clear the temporary certificate challenge route.")
                staged_challenge = False
            saved = {p: (p.read_bytes(), p.stat().st_mode & 0o777) if p.exists() else None for p in (env, chain, key, *configs)}
            if run(acme, "--home", "/root/.acme.sh", "--install-cert", "-d", domains[0], "--ecc", "--fullchain-file", str(chain),
                   "--key-file", str(key), "--reloadcmd", "systemctl reload nginx", timeout=30) != 0:
                raise RuntimeError("The renewed certificate could not be written")
            ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER).load_cert_chain(chain, key)
            for domain in domains:
                if run("openssl", "verify", "-untrusted", str(chain), "-verify_hostname", domain, str(chain)) != 0:
                    raise RuntimeError(f"The installed certificate is untrusted or does not cover {domain}")
            lines.append(f'SAN_DOMAINS="{" ".join(domains)}"')
            env.write_text("\n".join(lines) + "\n", encoding="utf-8")
            node_config = configs[0]
            source = node_config.read_text(encoding="utf-8") if node_config.is_file() else ""
            updated, matches = re.subn(r"(?m)^([ \t]*server_name)[ \t]+[^;\n]+;",
                                       lambda match: match[1] + " " + " ".join(domains) + ";", source)
            if matches:
                node_config.write_text(updated, encoding="utf-8")
            elif run("bash", str(renderer), timeout=50) != 0:
                raise RuntimeError("Could not render the node configuration: " + " ".join(output[-1].splitlines()[-2:])[-350:])
            if run("nginx", "-t") != 0:
                raise RuntimeError("Nginx rejected the node configuration: " + " ".join(output[-1].splitlines()[-3:])[-440:])
            if run("systemctl", "reload", "nginx") != 0:
                raise RuntimeError("nginx could not reload the new configuration")
            for service in ("xray", "zivpn"):
                if svcoff.is_off(service):
                    continue
                unit = subprocess.run(("systemctl", "show", "-p", "LoadState", "--value", service),
                                      capture_output=True, text=True, timeout=15, check=False)
                if unit.returncode == 0 and unit.stdout.strip() == "loaded":
                    restarted.append(service)
                    if run("systemctl", "restart", service) != 0:
                        raise RuntimeError(f"{service} failed to restart")
            cert_health.record(True, domains=domains)
            return {"ok": True, "nodeId": cfg.node_id, "kind": "letsencrypt", "issued": domains, "log": "\n\n".join(output)[-8000:]}
        except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
            if saved:
                for path, snapshot in saved.items():
                    try:
                        if snapshot is None:
                            path.unlink(missing_ok=True)
                        else:
                            path.write_bytes(snapshot[0])
                            path.chmod(snapshot[1])
                    except OSError:
                        log.exception("Could not restore TLS transaction file %s", path)
                for command in [("systemctl", "reload", "nginx"), *(("systemctl", "restart", svc) for svc in restarted)]:
                    try:
                        run(*command)
                    except (OSError, subprocess.SubprocessError):
                        log.exception("Could not restore service after TLS rollback")
            cert_health.record(False, domains=requested)
            return {"ok": False, "error": str(exc), "issued": [], "log": "\n\n".join(output)[-8000:]}
        finally:
            try:
                challenge_file.unlink(missing_ok=True)
                if staged_challenge:
                    challenge_vhost.unlink(missing_ok=True)
                    run("systemctl", "reload", "nginx")
            except (OSError, subprocess.SubprocessError):
                log.exception("Could not clean up the certificate challenge route")
            _CERT_ISSUE_LOCK.release()

    @app.post("/rpc/cert.export")
    def cert_export(raw: bytes = Depends(_verified_body)):
        """Return the PUBLIC certificate chain this node serves so the panel
        can show it to an admin (e.g. to paste into a CDN's origin/custom
        certificate box). The private key is never read or returned."""
        import os
        path = "/etc/autoscript/tls/fullchain.pem"
        if not os.path.exists(path):
            return {"ok": False, "error": "no certificate installed on this node"}
        try:
            with open(path, "r", encoding="utf-8", errors="ignore") as f:
                chain = f.read()
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "error": f"cannot read certificate: {e}"}
        domains = []
        try:
            san = subprocess.run(
                ["openssl", "x509", "-in", path, "-noout", "-ext", "subjectAltName"],
                capture_output=True, text=True, timeout=5, check=False,
            )
            if san.returncode == 0:
                domains = re.findall(r"DNS:([a-zA-Z0-9.-]+)(?=[,\s]|$)", san.stdout)[:100]
        except (OSError, subprocess.SubprocessError):
            pass
        return {
            "ok": True,
            "nodeId": cfg.node_id,
            "fullchain": chain[-40000:],
            "issuedAt": int(os.path.getmtime(path)),
            "domains": domains,
        }

    @app.post("/rpc/agent.cert")
    def agent_cert(raw: bytes = Depends(_verified_body)):
        """Return the PUBLIC self-signed cert this agent presents on its
        control listeners (the one whose SHA-256 the panel pins).

        The panel needs the certificate itself — not just its hash — to open a
        gRPC channel: gRPC verifies the chain, so the panel trusts this exact
        cert as the only root. It accepts the answer only when the hash matches
        the pin it already holds, so this endpoint cannot introduce trust it
        doesn't already have. The private key is never read.
        """
        try:
            pem = cfg.server_cert.read_text(encoding="utf-8", errors="ignore")
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "error": f"cannot read agent certificate: {e}"}
        return {
            "ok": True,
            "nodeId": cfg.node_id,
            "pem": pem,
            "grpcPort": cfg.grpc_port,
        }

    @app.post("/rpc/node.config")
    def node_config(raw: bytes = Depends(_verified_body)):
        """Master pushes the panel-side node row (protocols, transports,
        traffic cap, status). Best-effort apply — unknown fields are stored
        for diagnostics but never fail the call."""
        import json
        body = json.loads(raw or b"{}")
        applied: list[str] = []
        # Identity first: adopt the panel's uuid for this node so both sides
        # key every ledger, pin and scope off the SAME immutable value. The
        # panel's copy is authoritative when they disagree (it owns the row).
        try:
            pushed_uuid = str(body.get("nodeUuid") or "").strip()
            if pushed_uuid and pushed_uuid != cfg.node_uuid:
                from .config import write_node_uuid
                write_node_uuid(pushed_uuid)
                object.__setattr__(cfg, "node_uuid", pushed_uuid)
                applied.append("nodeUuid")
        except Exception:
            pass
        try:
            protos = set(body.get("protocols") or [])
            obfs = (body.get("zivpnObfs") or "").strip()
            if obfs:
                try:
                    if zivpn.set_obfs(obfs):
                        applied.append("zivpn:obfs")
                except Exception:
                    pass
            status = body.get("status")
            if status == "disabled":
                for svc in (xray, zivpn, ssh):
                    try: svc.stop()
                    except Exception: pass
                applied.append("status:disabled")
                return {"ok": True, "applied": applied, "nodeId": cfg.node_id}
            if status == "enabled":
                applied.append("status:enabled")
            for name, svc in (("xray", xray), ("zivpn", zivpn), ("ssh", ssh)):
                if name in protos:
                    try:
                        svc.restart()
                        applied.append(name)
                    except Exception:
                        pass
                elif status == "enabled":
                    try:
                        svc.stop()
                        applied.append(f"{name}:stopped")
                    except Exception:
                        pass
        except Exception as e:
            return {"ok": False, "error": str(e), "applied": applied}
        return {"ok": True, "applied": applied, "nodeId": cfg.node_id, "nodeUuid": cfg.node_uuid}

    @app.post("/rpc/ping")
    def ping(raw: bytes = Depends(_verified_body)):
        """Liveness probe the panel calls when heartbeats stop arriving.
        Cheap, no side effects — proves the agent process is alive and
        reports which service planes are up so the panel can decide whether
        to restart the node or mark it offline."""
        from .version import current as agent_version
        return {
            "ok": True,
            "nodeId": cfg.node_id,
            "ts": int(time.time()),
            "agentVersion": agent_version(),
            "services": {
                "xray": xray.is_up(),
                "nginx": nginx.is_up(),
                "zivpn": zivpn.is_up(),
                "ssh": ssh.is_up(),
            },
        }

    @app.post("/rpc/vpn.halt")
    def vpn_halt(raw: bytes = Depends(_verified_body)):
        """Stop the traffic planes but keep the agent alive.

        Used when the node hits its provider NIC quota: the box must stop
        carrying VPN traffic immediately, yet stay reachable so the panel can
        keep reading NIC counters and re-enable it once the cap is raised or
        the billing cycle rolls over. `agent.stop` cannot be used for this —
        it kills the very process that would bring the node back.
        """
        import json as _json
        try:
            body = _json.loads(raw or b"{}")
        except Exception:
            body = {}
        resume = bool(body.get("resume"))
        # sshd is deliberately left running: stopping it would lock the
        # operator out of the box they are trying to fix.
        done: list[str] = []
        for name, svc in (("xray", xray), ("zivpn", zivpn)):
            try:
                svc.restart() if resume else svc.stop()
                done.append(name)
            except Exception:
                pass
        return {"ok": True, "nodeId": cfg.node_id,
                "action": "resume" if resume else "halt", "planes": done,
                "reason": str(body.get("reason") or "")}

    @app.post("/rpc/agent.rotate_key")
    def agent_rotate_key(raw: bytes = Depends(_verified_body)):
        import json
        import os
        import re
        import subprocess
        import threading
        body = json.loads(raw or b"{}")
        new = str(body.get("secret") or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{43,256}", new):
            raise HTTPException(400, "invalid key")
        node_env = "/etc/default/autoscript-node"
        lines: list[str] = []
        if os.path.exists(node_env):
            with open(node_env, "r", encoding="utf-8") as f:
                lines = f.readlines()
        found = False
        for i, line in enumerate(lines):
            if line.partition("=")[0].strip() == "SHARED_SECRET":
                lines[i] = f"SHARED_SECRET={new}\n"
                found = True
        if not found:
            lines.append(f"SHARED_SECRET={new}\n")
        tmp = node_env + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.writelines(lines)
        os.chmod(tmp, 0o600)
        os.replace(tmp, node_env)
        ack, ack512 = nodecrypto.sign_pair(new, f"rotate-ack:{cfg.node_id}")

        def _self_restart() -> None:
            time.sleep(2)
            try:
                subprocess.run(["systemctl", "restart", "autoscript-node"], timeout=30)
            except Exception:
                pass

        threading.Thread(target=_self_restart, daemon=True).start()
        log.info("node key rotated; agent restarting to load it")
        return {"ok": True, "nodeId": cfg.node_id, "ack": ack, "ack512": ack512}

    def _reality_rebuild() -> None:
        try:
            from . import heartbeat as _hb
            cached = _hb._last_user_set[0]
            if cached:
                _hb._apply_user_set(cached, _hb._users_rev[0])
        except Exception as e:
            log.warning("reality rebuild failed: %s", type(e).__name__)

    @app.post("/rpc/reality.view")
    def reality_view(raw: bytes = Depends(_verified_body)):
        from .services import reality as _r
        return {"ok": True, "nodeId": cfg.node_id, **_r.settings_view()}

    @app.post("/rpc/reality.regenerate")
    def reality_regenerate(raw: bytes = Depends(_verified_body)):
        from .services import reality as _r
        if not _r.regenerate():
            return {"ok": False, "error": "could not generate REALITY keys (xray x25519 unavailable)"}
        _reality_rebuild()
        return {"ok": True, "nodeId": cfg.node_id, **_r.settings_view()}

    @app.post("/rpc/reality.short_ids")
    def reality_short_ids(raw: bytes = Depends(_verified_body)):
        import json
        from .services import reality as _r
        body = json.loads(raw or b"{}")
        try:
            _r.set_short_ids(list(body.get("add") or []), list(body.get("remove") or []))
        except ValueError as e:
            return {"ok": False, "error": str(e)}
        _reality_rebuild()
        return {"ok": True, "nodeId": cfg.node_id, **_r.settings_view()}

    @app.post("/rpc/reality.check_dest")
    def reality_check_dest(raw: bytes = Depends(_verified_body)):
        import json
        from .services import reality as _r
        body = json.loads(raw or b"{}")
        err = _r.check_dest(str(body.get("dest") or "").strip().lower())
        return {"ok": not err, "error": err, "nodeId": cfg.node_id, "publicKey": _r.settings_view().get("publicKey", "")}

    @app.post("/rpc/reality.settings")
    def reality_settings_rpc(raw: bytes = Depends(_verified_body)):
        import json
        from .services import reality as _r
        body = json.loads(raw or b"{}")
        try:
            _r.set_settings(
                body.get("dest") if "dest" in body else None,
                list(body.get("serverNames")) if isinstance(body.get("serverNames"), list) else None,
            )
        except ValueError as e:
            return {"ok": False, "error": str(e)}
        _reality_rebuild()
        return {"ok": True, "nodeId": cfg.node_id, **_r.settings_view()}

    @app.post("/rpc/node.restart")

    def node_restart(raw: bytes = Depends(_verified_body)):
        """Recovery path: the node is reachable but stopped reporting.
        Restart every service plane, then restart the agent itself shortly
        after this response is flushed so the heartbeat loop comes back."""
        restarted: list[str] = []
        for name, svc in (("xray", xray), ("nginx", nginx), ("zivpn", zivpn), ("ssh", ssh)):
            try:
                svc.restart()
                restarted.append(name)
            except Exception:
                pass

        import subprocess, threading

        def _self_restart() -> None:
            time.sleep(2)
            try:
                subprocess.run(["systemctl", "restart", "autoscript-node"], timeout=30)
            except Exception:
                pass

        threading.Thread(target=_self_restart, daemon=True).start()
        return {"ok": True, "nodeId": cfg.node_id, "restarted": restarted, "agent": "restarting"}


    @app.post("/rpc/node.health")
    def node_health(raw: bytes = Depends(_verified_body)):
        """Post-update/rebuild health checks. Return exact failed checks so the
        panel can mark the node update failed and show retryable details."""
        import shutil
        from .version import current as agent_version
        checks = {
            "agent": True,
            "xray": xray.wait_until_up(),
            "nginx": nginx.is_up(),
            "zivpn": zivpn.is_up(),
            "ssh": ssh.is_up(),
            "xray_binary": bool(shutil.which("xray")),
        }
        failed = [k for k, ok in checks.items() if not ok]
        return {"ok": not failed, "nodeId": cfg.node_id, "agentVersion": agent_version(),
                "checks": checks, "error": ", ".join(failed) if failed else ""}

    @app.post("/rpc/net.speedtest")
    async def net_speedtest(
        raw: bytes = Depends(_verified_body),
    ):
        """Measure what this box can actually push, and derive serving capacity.

        Called once automatically right after install (so every node has a
        capacity figure) and on demand from the panel."""
        import json
        from .services import netbench
        body = json.loads(raw or b"{}") or {}
        # netbench blocks (sockets + subprocesses). Running it inline froze the
        # whole agent event loop for the length of the test, so heartbeats
        # stopped and the panel declared the node — and the benchmark — dead.
        # Hard reply deadline. Even if a mirror trickles bytes forever, the
        # panel must get an answer well inside its own 45 s budget — a partial
        # result with a reason beats "timeout after 46000ms".
        try:
            res = await asyncio.wait_for(
                asyncio.to_thread(
                    netbench.speedtest,
                    bytes_n=int(body.get("bytes") or 50_000_000),
                    timeout=int(body.get("timeoutSec") or 30),
                ),
                timeout=float(netbench.TOTAL_BUDGET_SEC) + 6.0,
            )
        except asyncio.TimeoutError:
            res = {
                "ok": False, "iface": "", "linkMbps": 0, "downMbps": 0.0, "upMbps": 0.0,
                "measuredAt": int(time.time() * 1000),
                "error": "speedtest exceeded node budget (slow or blocked uplink)",
            }
        return {**res, "nodeId": cfg.node_id}


    @app.post("/rpc/net.probe")
    async def net_probe(
        raw: bytes = Depends(_verified_body),
    ):
        """Latency / jitter / packet-loss from this node to a set of targets."""
        import json
        from .services import netbench
        try:
            body = json.loads(raw or b"{}") or {}
            if not isinstance(body, dict):
                body = {}
            targets = body.get("targets")
            try:
                count = int(body.get("count") or 8)
            except (TypeError, ValueError):
                count = 8
            res = await asyncio.to_thread(
                netbench.probe,
                targets=list(targets) if isinstance(targets, list) else None,
                count=count,
            )
        except Exception as e:  # noqa: BLE001 — never answer a bare 500
            log.warning("net.probe failed: %s", e)
            res = {"ok": False, "results": [], "avgMs": 0.0, "lossPct": 100.0,
                   "jitterMs": 0.0, "error": f"probe failed: {e}"}
        return {**res, "nodeId": cfg.node_id}


    @app.post("/rpc/net.paths")
    async def net_paths(raw: bytes = Depends(_verified_body)):
        """Audit every client-facing path this node is supposed to serve.

        The panel builds client profiles from a fixed path table; a rendered
        nginx config that drifted from the template silently hands those
        clients an HTML error page ("Expecting 0 but actually 111"). This lets
        the panel see the drift instead of waiting for a customer to fail."""
        from .services import pathaudit
        body = json.loads(raw or b"{}") or {}
        res = await asyncio.to_thread(pathaudit.audit, str(body.get("host") or ""))
        return {**res, "nodeId": cfg.node_id}

    @app.post("/rpc/net.paths.heal")
    async def net_paths_heal(raw: bytes = Depends(_verified_body)):
        """Audit client paths and re-render the managed config when they drift.

        Same repair the background watchdog performs, on demand."""
        from .services import pathheal
        body = json.loads(raw or b"{}") or {}
        res = await asyncio.to_thread(pathheal.check_and_heal, bool(body.get("force")))
        return {**res, "nodeId": cfg.node_id}

    @app.post("/rpc/node.resync_config")
    def node_resync_config(raw: bytes = Depends(_verified_body)):
        """Re-render managed nginx + Xray config without reinstalling packages or certs."""
        _ = json.loads(raw or b"{}")
        steps: dict[str, dict] = {}

        def _run(label: str, cmd: list[str], timeout: int = 60, env: dict | None = None) -> subprocess.CompletedProcess:
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=env)
            steps[label] = {
                "ok": res.returncode == 0,
                "code": res.returncode,
                "stdout": (res.stdout or "")[-4000:],
                "stderr": (res.stderr or "")[-4000:],
            }
            return res

        script = "/opt/autoscript-node/render-config.sh"
        if not os.path.isfile(script):
            steps["configRendered"] = {"ok": False, "stderr": f"{script} is missing; update the node agent first"}
            return {"ok": False, "nodeId": cfg.node_id, "steps": steps, "error": steps["configRendered"]["stderr"]}

        env = os.environ.copy()
        env_file = "/etc/default/autoscript-node"
        if os.path.isfile(env_file):
            # Let bash source the file safely in the child shell; it contains the
            # node domain/port values that the installer used for nginx.
            cmd = ["bash", "-lc", f"set -a; . {env_file}; set +a; exec bash {script}"]
        else:
            cmd = ["bash", script]
        rendered = _run("configRendered", cmd, timeout=90, env=env)
        if rendered.returncode != 0:
            return {"ok": False, "nodeId": cfg.node_id, "steps": steps, "error": steps["configRendered"].get("stderr") or "config render failed"}

        test = _run("nginxValidated", ["nginx", "-t"], timeout=20)
        if test.returncode != 0:
            return {"ok": False, "nodeId": cfg.node_id, "steps": steps, "error": steps["nginxValidated"].get("stderr") or "nginx -t failed"}

        reload_res = _run("nginxReloaded", ["systemctl", "reload", "nginx"], timeout=20)
        if reload_res.returncode != 0:
            reload_res = _run("nginxReloaded", ["systemctl", "restart", "nginx"], timeout=30)
            if reload_res.returncode != 0:
                return {"ok": False, "nodeId": cfg.node_id, "steps": steps, "error": steps["nginxReloaded"].get("stderr") or "nginx reload/restart failed"}

        from .services import svcoff
        if svcoff.is_off("xray"):
            return {"ok": True, "nodeId": cfg.node_id, "steps": steps}
        xr = _run("xrayRestarted", ["systemctl", "restart", "xray"], timeout=30)
        if xr.returncode != 0:
            return {"ok": False, "nodeId": cfg.node_id, "steps": steps, "error": steps["xrayRestarted"].get("stderr") or "xray restart failed"}
        return {"ok": True, "nodeId": cfg.node_id, "steps": steps}

    @app.post("/rpc/node.rebuild")
    def node_rebuild(raw: bytes = Depends(_verified_body)):
        """Re-apply permanent performance tuning and restart service planes.

        User/Xray config itself remains panel-owned and is regenerated by the
        next users.apply push; this endpoint deliberately preserves domains,
        certificates, ports, routing and custom Xray settings.
        """
        tuning = performance.apply()
        restarted: list[str] = []
        for name, svc in (("xray", xray), ("nginx", nginx), ("zivpn", zivpn), ("ssh", ssh)):
            try:
                svc.restart()
                restarted.append(name)
            except Exception:
                pass
        return {"ok": True, "nodeId": cfg.node_id, "tuning": tuning, "restarted": restarted}

    @app.post("/rpc/agent.update_safe")
    def agent_update_safe(raw: bytes = Depends(_verified_body)):
        """Atomic entrypoint for the panel's safe-update flow.

        The update itself is still delegated to agent.update so the HTTP
        response can flush before systemd restarts us. Before returning we take
        a snapshot, re-apply performance tuning, rebuild/restart services and
        run health checks. If any pre-detach step fails the panel receives a
        concrete error and can retry/rollback.
        """
        import json
        try:
            _ = json.loads(raw or b"{}")
        except (ValueError, UnicodeDecodeError):
            return {"ok": False, "error": "invalid JSON body"}
        try:
            backup = backup_snapshot(raw)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"backup failed: {exc}"[:300]}
        if not backup.get("ok"):
            return {"ok": False, "error": "backup failed"}
        tuning = performance.apply()
        rebuilt = []
        _installed = getattr(zivpn, "is_installed", None)
        zivpn_present = bool(_installed()) if _installed else False
        planes = [("xray", xray), ("nginx", nginx), ("ssh", ssh)]
        if zivpn_present:
            planes.insert(2, ("zivpn", zivpn))
        for name, svc in planes:
            try:
                svc.restart()
                rebuilt.append(name)
            except Exception:
                return {"ok": False, "error": f"restart failed: {name}"}
        # Xray and ZIVPN can briefly be `activating`/`auto-restart` while they
        # bind every managed listener. Wait for that normal recovery window
        # instead of failing an update from one immediate systemctl sample.
        # A node without the ZIVPN plane installed is not unhealthy.
        # A health probe that cannot even run (systemctl missing/denied, an
        # older service module) used to escape as an HTTP 500; answer with a
        # readable error instead so the panel can fall back to agent.update.
        try:
            health = {
                "xray": getattr(xray, "wait_until_up", xray.is_up)(),
                "nginx": nginx.is_up(),
                "ssh": ssh.is_up(),
            }
            health["zivpn"] = getattr(zivpn, "wait_until_up", zivpn.is_up)() if zivpn_present else None
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "nodeId": cfg.node_id,
                    "error": f"health failed: {type(exc).__name__}: {exc}"[:300]}
        # ZIVPN is an optional, non-critical plane: a node whose zivpn unit is
        # present but refuses to come up must NOT block the agent update, or
        # the node is stuck on old code forever ("health failed: zivpn").
        # Report it as a warning instead and keep going.
        failed = [k for k, ok in health.items() if ok is False and k != "zivpn"]
        warnings = ["zivpn"] if health.get("zivpn") is False else []
        if failed:
            return {"ok": False, "error": "health failed: " + ", ".join(failed), "health": health}

        # Chain to the existing detached updater last. It will restart the
        # autoscript-node unit under the newly downloaded code.
        update = agent_update(raw)
        return {"ok": bool(update.get("ok")), "nodeId": cfg.node_id, "backup": backup, "tuning": tuning, "restarted": rebuilt, "warnings": warnings, "update": update}

    @app.post("/rpc/service.manage")
    def service_manage(raw: bytes = Depends(_verified_body)):
        """Install / reinstall / uninstall / turn on / turn off / restart one
        protocol. Runs detached; poll service.manage.status for the result."""
        import json
        from .services import svcmanage
        body = json.loads(raw or b"{}")
        res = svcmanage.start(str(body.get("service") or ""), str(body.get("action") or ""))
        res["nodeId"] = cfg.node_id
        return res

    @app.post("/rpc/service.manage.status")
    def service_manage_status(raw: bytes = Depends(_verified_body)):
        from .services import svcmanage, svcoff
        return {"ok": True, "nodeId": cfg.node_id, "job": svcmanage.status(),
                "off": svcoff.off_list()}

    @app.post("/rpc/protocol.updates")
    def protocol_updates(raw: bytes = Depends(_verified_body)):
        from .services.protocol_updates import status
        return {"ok": True, "nodeId": cfg.node_id, "updates": status()}

    @app.post("/rpc/agent.stop")
    def agent_stop(raw: bytes = Depends(_verified_body)):
        """Stop the agent service (systemctl stop autoscript-node). The unit
        will stay down until an admin starts it again — used by the bulk
        'Stop all' action so nodes don't auto-recover from the panel's view."""
        import subprocess, threading

        def _stop() -> None:
            time.sleep(1)
            try:
                subprocess.run(["systemctl", "stop", "autoscript-node"], timeout=30)
            except Exception:
                pass

        threading.Thread(target=_stop, daemon=True).start()
        return {"ok": True, "nodeId": cfg.node_id, "agent": "stopping"}

    @app.post("/rpc/agent.update")
    def agent_update(raw: bytes = Depends(_verified_body)):
        """Update the node in place — no SSH, no reinstall from the admin's
        laptop. Always a CLEAN REBUILD: the shipped updater replaces the whole
        install tree with the newest published code, drops what the release no
        longer ships, re-renders every config and restarts the data plane on
        the same ports. The process is detached so systemd can respawn the
        agent under the new code."""
        import json, os, shutil, subprocess, threading, shlex
        _ = json.loads(raw or b"{}")
        local = "/usr/local/bin/autoscript-node-update"
        # Repair OS dependencies an older install may be missing before the
        # code update runs. `ping` (iputils-ping) is required by net.probe —
        # without it every quality probe fails and the panel shows the node as
        # degraded even though its VPN stack is perfectly healthy.
        ensure_pkgs = (
            "miss=; for b in ping curl jq openssl tar; do command -v $b >/dev/null 2>&1 || "
            "miss=\"$miss $(case $b in ping) echo iputils-ping;; *) echo $b;; esac)\"; done; "
            "if [ -n \"$miss\" ]; then "
            "DEBIAN_FRONTEND=noninteractive apt-get update -y >/dev/null 2>&1 || true; "
            "DEBIAN_FRONTEND=noninteractive apt-get install -y $miss >/dev/null 2>&1 || true; fi; "
        )
        if os.path.exists(local) and os.access(local, os.X_OK):
            cmd = [
                "bash", "-lc",
                ensure_pkgs + f"{shlex.quote(local)} >>/var/log/autoscript/agent-update.log 2>&1",
            ]
            source = local
        elif cfg.master:
            # Node installed before the shipped updater existed: fetch the
            # release and run ITS updater, so even the bootstrap path performs
            # the same clean rebuild instead of a partial file copy.
            master = cfg.master.rstrip("/")
            script = (
                "set -euo pipefail; mkdir -p /opt/autoscript-node /var/log/autoscript; "
                "tmp=$(mktemp -d); trap 'rm -rf \"$tmp\"' EXIT; "
                # Cache-busted + no-cache so a CDN can never hand back the
                # previous release (the classic "Update did nothing" bug), and
                # the payload is verified to be a real archive before use, so a
                # challenge/login page is reported instead of half-extracted.
                f"url={shlex.quote(master + '/api/public/node-agent.tar.gz')}?nocache=$(date +%s)-$$; "
                "curl -fsSL --max-time 300 -H 'Cache-Control: no-cache, no-store, max-age=0' "
                "-H 'Pragma: no-cache' -H 'Accept: application/gzip' "
                "-H 'User-Agent: reignovax-node-updater' \"$url\" -o \"$tmp/agent.tgz\"; "
                "tar -tzf \"$tmp/agent.tgz\" >/dev/null 2>&1 || "
                "{ echo 'panel returned a page, not a release — a CDN or login screen is in front of the panel; "
                "set MASTER_DIRECT or PANEL_ORIGIN_IP in /etc/default/autoscript-node'; exit 1; }; "
                "mkdir -p \"$tmp/x\"; tar -xzf \"$tmp/agent.tgz\" -C \"$tmp/x\"; "
                "src=$(dirname \"$(find \"$tmp/x\" -maxdepth 5 -type d -name agent -print -quit)\"); "
                "[ -f \"$src/scripts/node-update.sh\" ] || { echo 'payload has no scripts/node-update.sh'; exit 1; }; "
                "bash \"$src/scripts/node-update.sh\" --src \"$src\""
            )
            cmd = ["bash", "-lc", ensure_pkgs + script + " >>/var/log/autoscript/agent-update.log 2>&1"]
            source = f"{master}/api/public/node-agent.tar.gz"
        else:
            return {
                "ok": False, "nodeId": cfg.node_id,
                "error": "no updater and MASTER is not configured — reinstall this node once to seed updater support",
            }


        def _run() -> None:
            time.sleep(1)  # let the RPC response flush first
            try:
                # Run the updater in its OWN transient systemd unit, not as a
                # child of the agent. Two reasons this matters:
                #   1. the agent unit is sandboxed (ProtectSystem=strict), and
                #      children inherit that sandbox — pip/venv/nginx -t then
                #      hit "Read-only file system";
                #   2. children live in the agent's cgroup, so the update's own
                #      `systemctl restart autoscript-node` (or the panel's
                #      restart step) kills the updater mid-copy and the node
                #      keeps running the OLD code — the update silently no-ops.
                shell = " ".join(cmd[2:]) if len(cmd) > 2 else ""
                if shutil.which("systemd-run") and shell:
                    transient = [
                        "systemd-run",
                        "--unit=autoscript-node-update",
                        "--collect",
                        "--description=GRVPN node agent update",
                        "--property=Type=oneshot",
                        "--property=TimeoutStartSec=900",
                        "--setenv=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                        "bash", "-lc", shell,
                    ]
                    rc = subprocess.run(
                        transient, stdin=subprocess.DEVNULL,
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                    ).returncode
                    if rc == 0:
                        return
                subprocess.Popen(
                    cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL, start_new_session=True,
                )
            except Exception:
                pass

        threading.Thread(target=_run, daemon=True).start()
        return {"ok": True, "nodeId": cfg.node_id, "agent": "updating", "source": source}


    @app.middleware("http")
    async def _sign_response(request: Request, call_next):
        """Prove to the panel that THIS response came from a host holding the
        shared secret. Lets the panel safely re-pin our TLS cert after a
        re-issue instead of failing every RPC with 'fingerprint mismatch'."""
        response = await call_next(request)
        if not secret:
            return response
        body = b""
        async for chunk in response.body_iterator:      # type: ignore[attr-defined]
            body += chunk if isinstance(chunk, bytes) else str(chunk).encode()
        ts = str(int(time.time()))
        sig, sig512 = nodecrypto.sign_pair(secret, ts.encode() + b"." + body)
        headers = dict(response.headers)
        headers.pop("content-length", None)
        headers["x-node-timestamp"] = ts
        headers["x-node-signature"] = sig
        headers["x-node-signature-512"] = sig512
        return Response(content=body, status_code=response.status_code,
                        headers=headers, media_type=response.media_type)

    return app
