#!/usr/bin/env bash
set -euo pipefail

chart="helm/workload-governor"
tmpdir="$(mktemp -d)"
trap 'rm -rf "$tmpdir"' EXIT

render() {
  helm template wg "$chart" "$@"
}
checksum() {
  awk '/checksum\/config:/ { print $2; exit }' "$1"
}

render > "$tmpdir/default-a.yaml"
render > "$tmpdir/default-b.yaml"
render --set config.LOG_LEVEL=debug > "$tmpdir/app-config.yaml"
render --set dashboard.enabled=true > "$tmpdir/dashboard-only.yaml"

default_a="$(checksum "$tmpdir/default-a.yaml")"
default_b="$(checksum "$tmpdir/default-b.yaml")"
app_config="$(checksum "$tmpdir/app-config.yaml")"
dashboard_only="$(checksum "$tmpdir/dashboard-only.yaml")"
[[ -n "$default_a" ]] || { echo 'missing checksum/config annotation' >&2; exit 1; }
[[ "$default_a" == "$default_b" ]] || { echo 'identical renders produced different config checksums' >&2; exit 1; }
[[ "$default_a" != "$app_config" ]] || { echo 'application config change did not change checksum' >&2; exit 1; }
[[ "$default_a" == "$dashboard_only" ]] || { echo 'dashboard-only setting changed application config checksum' >&2; exit 1; }

if render --set startupProbe.enabled=false > "$tmpdir/no-startup.yaml"; then
  ! grep -q '^          startupProbe:' "$tmpdir/no-startup.yaml" || {
    echo 'disabled startup probe was rendered' >&2; exit 1;
  }
else
  echo 'disabled startup probe render failed' >&2; exit 1
fi

if render --set startupProbe.failureThreshold=1000 > "$tmpdir/invalid-startup.yaml" 2> "$tmpdir/startup-error.txt"; then
  echo 'startup probe budget beyond progress deadline was accepted' >&2; exit 1
fi
grep -q 'startup probe budget' "$tmpdir/startup-error.txt" || {
  echo 'startup probe failure omitted the calculated budget diagnostic' >&2; exit 1;
}

if render --set serviceMonitor.enabled=true > "$tmpdir/no-crd.yaml" 2> "$tmpdir/monitor-error.txt"; then
  echo 'ServiceMonitor rendered without its CRD capability' >&2; exit 1
fi
grep -q 'requires the Prometheus Operator ServiceMonitor CRD' "$tmpdir/monitor-error.txt" || {
  echo 'missing ServiceMonitor CRD diagnostic was unclear' >&2; exit 1;
}
render --api-versions monitoring.coreos.com/v1/ServiceMonitor \
  --set serviceMonitor.enabled=true > "$tmpdir/servicemonitor.yaml"
grep -q '^kind: ServiceMonitor$' "$tmpdir/servicemonitor.yaml"

render --set topologySpreadConstraints[0].maxSkew=1 \
  --set topologySpreadConstraints[0].topologyKey=topology.kubernetes.io/zone \
  --set topologySpreadConstraints[0].whenUnsatisfiable=ScheduleAnyway \
  > "$tmpdir/topology.yaml"
grep -q 'app.kubernetes.io/instance: wg' "$tmpdir/topology.yaml"
