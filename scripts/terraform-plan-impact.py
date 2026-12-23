#!/usr/bin/env python3
"""Print a concise, deterministic resource-action summary for terraform show -json."""
import collections
import json
import sys

plan = json.load(sys.stdin)
counts = collections.Counter()
for item in plan.get("resource_changes", []):
    actions = item.get("change", {}).get("actions", [])
    if not actions or actions == ["no-op"]:
        continue
    resource_type = item.get("type", "unknown")
    action = "replace" if "create" in actions and "delete" in actions else actions[0]
    counts[(resource_type, action)] += 1

if not counts:
    print("No resource changes.")
else:
    print("| Resource type | Action | Count |")
    print("|---|---|---:|")
    for (resource_type, action), count in sorted(counts.items()):
        print(f"| {resource_type} | {action} | {count} |")
