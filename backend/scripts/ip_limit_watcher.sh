#!/usr/bin/env bash
# Enforce per-user IP limit for SSH sessions.
#
# Previous versions counted unique peer IPs and then killed however many sshd
# PIDs pgrep happened to return — with no correlation between which PIDs
# belonged to which IPs. That would just as easily disconnect an existing,
# long-standing device while leaving the actual over-limit newcomer connected.
#
# This version:
#   1. Builds a real pid → peer_ip map from `ss -tnp` (ESTABLISHED only).
#   2. Ranks unique IPs by their OLDEST sshd process start time (field 22 of
#      /proc/<pid>/stat) so genuine long-lived devices sort ahead of newcomers.
#   3. Keeps the `limit` oldest IPs; every PID whose peer IP is not in that
#      keep-set is terminated (the WHOLE offending device disconnects, not
#      "n − limit" arbitrary PIDs).
#
# IPv6-mapped IPv4 peers are normalised. Loopback / empty peers are ignored.
set -euo pipefail
# shellcheck disable=SC1091
source /etc/autoscript/agent.env
DB="$DB_PATH"
STATE_DIR="/run/autoscript-ip-limit"
GRACE_SECONDS="${SSH_IP_LIMIT_GRACE_SECONDS:-30}"
STRIKES_REQUIRED="${SSH_IP_LIMIT_STRIKES:-1}"
mkdir -p "$STATE_DIR" 2>/dev/null || true

mapfile -t ROWS < <(sqlite3 -separator '|' "$DB" \
  "SELECT username, ip_limit FROM accounts WHERE protocol='ssh' AND ip_limit>0;" 2>/dev/null || true)

ssh_user() {
  local base hash
  base=$(printf '%s' "$1" | sed 's/[^A-Za-z0-9_-]/-/g')
  [[ -n "$base" ]] || base=user
  if [[ ${#base} -le 32 ]]; then printf '%s' "$base"; return; fi
  hash=$(printf '%s' "$base" | sha256sum | awk '{print substr($1,1,8)}')
  printf '%s-%s' "${base:0:23}" "$hash"
}

legacy_ssh_user() {
  local base raw hash
  base=$(printf '%s' "$1" | sed 's/[^A-Za-z0-9_-]/-/g')
  [[ -n "$base" ]] || base=user
  raw="grvpn-${base}"
  if [[ ${#raw} -le 32 ]]; then printf '%s' "$raw"; return; fi
  hash=$(printf '%s' "$base" | sha256sum | awk '{print substr($1,1,8)}')
  printf 'grvpn-%s-%s' "${base:0:17}" "$hash"
}

peer_to_ip() {
  local raw="$1" ip
  ip="${raw%:*}"           # strip :port (last colon)
  ip="${ip#[}"; ip="${ip%]}" # strip brackets
  ip="${ip#::ffff:}"       # normalize v4-mapped
  printf '%s' "$ip"
}

# starttime (jiffies since boot) from /proc/<pid>/stat, robust to comm names
# that contain spaces or parentheses. Field 22 pre-comm-fix = field 20 after
# the closing `)`. Returns empty if the pid is gone.
pid_starttime() {
  local pid="$1"
  awk '{ n=index($0,")"); s=substr($0,n+2); split(s,a," "); print a[20] }' \
      "/proc/$pid/stat" 2>/dev/null || true
}

for row in "${ROWS[@]}"; do
  panel_user="${row%%|*}"; limit="${row##*|}"
  # Collect this panel-user's sshd PIDs (both the current and legacy account
  # naming schemes).
  pid_list=()
  for user in "$(ssh_user "$panel_user")" "$(legacy_ssh_user "$panel_user")"; do
    id -u "$user" >/dev/null 2>&1 || continue
    while read -r p; do
      [[ -n "$p" ]] && pid_list+=("$p")
    done < <(pgrep -u "$user" sshd 2>/dev/null || true)
  done
  ((${#pid_list[@]})) || continue

  # Build a set for O(1) membership tests, plus the grep-friendly alternation.
  declare -A my_pid=()
  for p in "${pid_list[@]}"; do my_pid[$p]=1; done
  pid_re=$(printf '%s\n' "${pid_list[@]}" | paste -sd'|' -)

  # Correlate: pid → peer_ip, ip → space-separated pid list, ip → min starttime.
  declare -A pid_ip=()
  declare -A ip_pids=()
  declare -A ip_min_start=()

  while IFS= read -r line; do
    peer=$(awk '{print $5}' <<<"$line")
    ip=$(peer_to_ip "$peer")
    case "$ip" in ""|127.*|::1|0.0.0.0|::) continue ;; esac
    # Every pid= reference on this row (there can be more than one process
    # sharing the socket, but usually just one sshd child).
    while IFS= read -r pid; do
      [[ -n "$pid" && -n "${my_pid[$pid]:-}" ]] || continue
      pid_ip[$pid]=$ip
      ip_pids[$ip]+="${ip_pids[$ip]:+ }$pid"
      st=$(pid_starttime "$pid")
      [[ "$st" =~ ^[0-9]+$ ]] || continue
      prev=${ip_min_start[$ip]:-}
      if [[ -z "$prev" ]] || (( st < prev )); then ip_min_start[$ip]=$st; fi
    done < <(grep -oE 'pid=[0-9]+' <<<"$line" | cut -d= -f2)
  done < <(ss -tnp state established 2>/dev/null | grep -E "pid=(${pid_re}),")

  n=${#ip_pids[@]}
  state_file="$STATE_DIR/$(printf '%s' "$panel_user" | sed 's/[^A-Za-z0-9_.-]/_/g')"

  if (( n <= limit )); then
    rm -f "$state_file" 2>/dev/null || true
    unset pid_ip ip_pids ip_min_start my_pid
    continue
  fi

  # Grace / strikes gate before we kick anything.
  now=$(date +%s)
  state_raw=$(cat "$state_file" 2>/dev/null || true)
  first="${state_raw%%|*}"
  strikes="${state_raw##*|}"
  [[ "$first" =~ ^[0-9]+$ ]] || first="$now"
  [[ "$strikes" =~ ^[0-9]+$ ]] || strikes=0
  strikes=$((strikes + 1))
  echo "${first}|${strikes}" >"$state_file" 2>/dev/null || true
  if (( now - first < GRACE_SECONDS )) && (( strikes < STRIKES_REQUIRED )); then
    unset pid_ip ip_pids ip_min_start my_pid
    continue
  fi

  # Rank IPs by min starttime ASCENDING (oldest device first). IPs with no
  # starttime sort last so they get kicked ahead of well-established sessions.
  ranked=()
  while IFS= read -r ip_line; do ranked+=("$ip_line"); done < <(
    for ip in "${!ip_pids[@]}"; do
      st=${ip_min_start[$ip]:-9999999999}
      printf '%s\t%s\n' "$st" "$ip"
    done | sort -n | awk -F'\t' '{print $2}'
  )

  kept=("${ranked[@]:0:limit}")
  kicked=("${ranked[@]:limit}")

  # Kill every PID whose peer IP is a kicked one.
  killed=0
  for ip in "${kicked[@]}"; do
    for pid in ${ip_pids[$ip]}; do
      kill -TERM "$pid" 2>/dev/null && killed=$((killed + 1)) || true
    done
  done

  logger -t ip-limit \
    "over-limit user=$panel_user ips=$n limit=$limit kept=[${kept[*]}] kicked=[${kicked[*]}] killed=$killed" \
    2>/dev/null || true

  unset pid_ip ip_pids ip_min_start my_pid
done
