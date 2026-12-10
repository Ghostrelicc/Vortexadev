"""Environment + on-disk state for the node agent."""
from __future__ import annotations
import os
import uuid as _uuid
from dataclasses import dataclass
from pathlib import Path

MTLS_DIR = Path("/etc/autoscript/mtls")
STATE_DIR = Path("/var/lib/autoscript-node")
UUID_FILE = STATE_DIR / "node-uuid"


def read_node_uuid() -> str:
    """The node's STABLE primary key.

    `node_id` is a human label the admin can rename and can even reuse after
    deleting a node, so it must never carry identity. This uuid is minted once
    (here, or adopted from the panel's first `node.config` push) and then
    echoed on every heartbeat so the panel can bind all state to it.
    """
    try:
        v = UUID_FILE.read_text(encoding="utf-8").strip()
        if v:
            return v
    except Exception:
        pass
    v = str(_uuid.uuid4())
    write_node_uuid(v)
    return v


def _stable_node_uuid() -> str:
    """Persisted uuid wins; NODE_UUID env only seeds a missing file.

    The panel may adopt a uuid via node.config (written to UUID_FILE). The env
    value from install time used to win on restart, so the agent came back
    under its OLD uuid, the panel treated it as a reinstall and dropped the
    node's user set — accounts vanished after every restart/update.
    """
    try:
        v = UUID_FILE.read_text(encoding="utf-8").strip()
        if v:
            return v
    except Exception:
        pass
    seed = (os.environ.get("NODE_UUID") or "").strip()
    if seed:
        return write_node_uuid(seed) or seed
    return read_node_uuid()


def write_node_uuid(value: str) -> str:
    """Persist a uuid (used when the panel pushes an authoritative one)."""
    v = str(value or "").strip()
    if not v:
        return ""
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        UUID_FILE.write_text(v + "\n", encoding="utf-8")
        UUID_FILE.chmod(0o600)
    except Exception:
        pass
    return v


@dataclass(frozen=True)
class Config:
    node_id: str
    # Stable identity, independent of the renameable `node_id` label.
    node_uuid: str
    master: str
    agent_port: int
    # gRPC control plane for heavy calls (account pushes, log tails, backups).
    # Convention: agent_port + 1, which install.sh opens in the same
    # panel-only firewall chain. GRPC_PORT overrides it.
    grpc_port: int
    bearer: str
    shared_secret: str
    # Client-cert paths (mTLS material written by install.sh).
    ca_pem: Path
    client_pem: Path
    # Self-signed server cert the agent presents on the HTTPS listener.
    # Panel pins its SHA-256 fingerprint (delivered via handshake).
    server_cert: Path
    server_key: Path

    @classmethod
    def from_env(cls) -> "Config":
        return cls(
            node_id=os.environ["NODE_ID"],
            node_uuid=_stable_node_uuid(),
            master=os.environ["MASTER"].rstrip("/"),
            agent_port=int(os.environ.get("AGENT_PORT", "4001")),
            grpc_port=int(
                os.environ.get("GRPC_PORT")
                or (int(os.environ.get("AGENT_PORT", "4001")) + 1)
            ),
            bearer=os.environ.get("BEARER", ""),
            shared_secret=os.environ.get("SHARED_SECRET", ""),
            ca_pem=MTLS_DIR / "ca.pem",
            client_pem=MTLS_DIR / "client.pem",
            server_cert=MTLS_DIR / "server.crt",
            server_key=MTLS_DIR / "server.key",
        )
