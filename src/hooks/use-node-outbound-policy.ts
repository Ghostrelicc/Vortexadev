import { useState, useEffect } from "react";
import { api, Outbound, OutboundPolicy } from "@/lib/api";
import { toast } from "@/lib/toast";

export function useNodeOutboundPolicy(nodeId?: string) {
  const [policy, setPolicy] = useState<OutboundPolicy | null>(null);
  const [loading, setLoading] = useState(false);
  const [outbounds, setOutbounds] = useState<Outbound[]>([]);

  const load = async () => {
    if (!nodeId) return;
    setLoading(true);
    try {
      const [p, list] = await Promise.all([
        api.outbounds.getPolicy(nodeId),
        api.outbounds.list(),
      ]);
      setPolicy(p);
      setOutbounds(list);
    } catch (e) {
      console.error("Failed to load node outbound policy", e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [nodeId]);

  const update = async (updates: Partial<OutboundPolicy>) => {
    if (!nodeId || !policy) return;
    try {
      const newPolicy = await api.outbounds.updatePolicy({
        nodeId,
        default: updates.default !== undefined ? updates.default : policy.default,
        byProtocol: updates.byProtocol !== undefined ? updates.byProtocol : policy.byProtocol,
      });
      setPolicy(newPolicy);
      toast.success("Node outbound policy updated", { important: true });
    } catch (e) {
      toast.error("Failed to update node outbound policy");
      throw e;
    }
  };

  return { policy, loading, outbounds, update, reload: load };
}
