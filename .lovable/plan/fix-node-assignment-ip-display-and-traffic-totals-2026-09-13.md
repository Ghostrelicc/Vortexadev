# Fix node assignment, IP display, and traffic totals

## Changes
- Import the uploaded Vortexa codebase without any repository metadata.
- Make account delivery retry against a newly paired node instead of reporting a successful queue indefinitely.
- Preserve and display each node's public address; reserve `127.0.0.1` only for the panel's local node.
- Make `/dash/api/traffic/totals` resolve reliably behind the `/dash` mount and return accumulated traffic totals.
- Add focused regression tests for these paths and run the relevant test/build checks.

## Technical details
- Reuse the durable heartbeat fingerprint and node registry identity for immediate RPC delivery.
- Normalize prefixed API paths before route dispatch so both `/api/...` and `/dash/api/...` work.
- Prevent loopback heartbeat/proxy addresses from overwriting a remote node's configured public IP.
