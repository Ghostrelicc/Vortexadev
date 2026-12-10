import { startFleetAutomation } from "@/lib/fleet-automation.server";
import { startFleetSync } from "@/lib/fleet-sync.server";
import { startRegistryBeatSync } from "@/lib/node-registry-sync.server";
import { registerFleetUsageSource } from "@/lib/fleet.server";
import { readUserTotals } from "@/lib/heartbeat/feed-snapshot.server";
import { readFleetBeats, startAgentBeatMirror } from "@/lib/agent-beats.server";
import { startLegacyKvAdopt } from "@/lib/legacy-kv-adopt.server";
import { readFleetIps } from "@/lib/heartbeat/ip-enforcement.server";
import { beats, fleetIps, userTotals } from "@/lib/heartbeat/state.server";

// 24/7 background sync. The worker owns presence + node up/down state so the
// panel is always current, whether or not an admin has a browser tab open.
// On the VPS the FastAPI agent receives node reports; mirror them so the
// jobs below see the same fleet the browser does.
startAgentBeatMirror();
// Values older panels saved in the FastAPI settings table move here once.
startLegacyKvAdopt();
startFleetSync(() => ({ beats: readFleetBeats(), fleetIps: readFleetIps() }));

// Quota/usage math runs server-side (see fleet.server.ts). The ledgers live in
// this module, so hand it a getter rather than letting that module import the
// route (which would create a cycle).
registerFleetUsageSource(() => ({ userTotals: readUserTotals() }));

// Policy automation (multi-login penalties, quota + expiry suspensions and the
// Telegram notices that go with them) runs on its own timer in this process.
// Admins observe and intervene; the routine actions never wait for a tab.
startFleetAutomation();

// Node registry facts that come from heartbeats (last seen, service health,
// install-complete, version, discovered nodes) are written here, never by an
// admin browser.
startRegistryBeatSync();
