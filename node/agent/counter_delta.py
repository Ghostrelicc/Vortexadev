"""Reset-safe delta computation for monotonic counters that periodically restart
from zero.

The counters this agent reads are NOT guaranteed monotonic across the process
lifetime:

* Xray stats-API counters live inside the xray-core process and drop to 0 on
  every restart (config push, upgrade, crash, cert-drift self-heal).
* iptables byte counters reset to 0 on reboot or any external ``-Z``/flush.
* NIC counters reset on interface flap or reboot.

``max(0, new - old)`` clamps a reset to 0 and silently discards real traffic.
``delta_since`` instead recognizes ``new < old`` as a reset and credits the
entire new value from that point forward.

Overcount is bounded by one sample interval (~15 s) and self-corrects on the
next sample — a far smaller and more honest error than indefinite undercount.
"""
from __future__ import annotations

from typing import Callable, Optional


ResetCallback = Callable[..., None]


def delta_since(
    new_value: int,
    old_value: Optional[int],
    *,
    on_reset: Optional[ResetCallback] = None,
    source: Optional[str] = None,
    max_credit: Optional[int] = None,
) -> int:
    """Return how much a monotonic counter moved, safely across resets.

    * ``old_value is None`` — first sample ever. Return 0 (no baseline to diff
      against). Intentionally conservative; matches existing "stay quiet on the
      very first sample" behavior across the agent.
    * ``new_value >= old_value`` — normal forward motion. Return the difference.
    * ``new_value < old_value`` — counter reset (process restart / reboot /
      flush). The value read right after a reset is at most one sample interval
      of traffic, so crediting it whole is only safe when it is *plausible* for
      one interval. ``max_credit`` expresses that bound (bytes the account
      could physically move in one sample); anything above it is a stale/large
      pre-reset residue and is credited as 0 rather than inflating usage.
      Xray's counters reset on every config push, and the panel pushes often —
      unbounded reset credit was the "sometimes 12 MB more" over-count.

    When ``on_reset`` is provided it is invoked on the reset branch with
    ``source=<source>, old=<int>, new=<int>`` so callers can push an operator
    event. Callback exceptions are swallowed — accounting must not fail because
    the alert feed is down.
    """
    if old_value is None:
        return 0
    try:
        new_i = int(new_value)
        old_i = int(old_value)
    except (TypeError, ValueError):
        return 0
    if new_i >= old_i:
        return new_i - old_i
    # Counter reset detected.
    if on_reset is not None:
        try:
            on_reset(source=source, old=old_i, new=new_i)
        except Exception:
            pass
    credit = max(0, new_i)
    if max_credit is not None:
        try:
            bound = max(0, int(max_credit))
        except (TypeError, ValueError):
            return 0
        if credit > bound:
            return 0
    return credit

