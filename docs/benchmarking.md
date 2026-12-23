# Benchmarking

The [committed baseline](../benchmarks-baseline.json) records four contract
operations. Its comment identifies GitHub Actions `ubuntu-latest`, Soroban
SDK 22.0.0 and native test mode. It gives no run ID or source commit.

**Prerequisite for fresh measurements** — This checkout lacks the Rust
`bench_` tests described below. Check the revision with
`git grep -n 'fn bench_' -- '*.rs'`. If absent, obtain the producing revision
or its archived output before reviewing numbers. Do not renew the baseline
from a run with zero matching tests. The checker exits 3 on empty input.

## Overview

The benchmark CI job:

1. Runs `cargo test --features testutils bench_ -- --nocapture`
2. Captures each `bench_<name>: <n> cpu_insns` line from the output
3. Compares against the committed baseline in `benchmarks-baseline.json`
4. Fails the job if any benchmark has increased by more than **10%**

Pull requests are blocked from merging when a regression is detected. Pushes to
`main` emit a warning instead of failing, which gives the team time to decide
whether the increase is intentional.

## Benchmarks

| Test name | What it measures |
|---|---|
| `bench_apply_for_issue` | Single `apply_for_issue` call: auth, guard, global-count r/w, app-entry write, TTL bumps, event |
| `bench_assign_issue` | Single `assign_issue` call given a pending application: app removal, assignment write, count updates |
| `bench_complete_assignment` | Single `complete_assignment` call given an active assignment: assignment removal, count decrement |
| `bench_check_consistency` | Four read-only queries combined: global count, org count, `has_applied`, `is_assigned` |

## Running Benchmarks Locally

From the repository root on a revision with the benchmark tests, use Rust
with Cargo, the locked dependencies and Node.js 20 (as in CI).

```bash
# Print all benchmark results to the terminal
cargo test --features testutils bench_ -- --nocapture

# Pipe through the check script to see pass/fail against the baseline
cargo test --features testutils bench_ -- --nocapture 2>&1 \
  | node scripts/check-benchmarks.js
```

Example output expected by the parser follows.

```
bench_apply_for_issue: 1987234 cpu_insns
bench_assign_issue: 2654890 cpu_insns
bench_complete_assignment: 2187654 cpu_insns
bench_check_consistency: 1543210 cpu_insns
```

## How the Measurement Works

An illustrative producer resets the Soroban budget before the measured call.

```rust
// Reset the cost tracker immediately before the operation.
env.budget().reset_default();
client.apply_for_issue(&contributor, &org, &1u32);
let cost = env.budget().cpu_instruction_cost();
println!("bench_apply_for_issue: {} cpu_insns", cost);
```

`cpu_instruction_cost()` returns the cumulative CPU instruction cost since the
last reset. The unit `cpu_insns` represents Soroban host budget instructions.
Use these native estimates for relative comparisons. They do not measure
elapsed time or predict a specific on-chain WASM fee.

## The Baseline File

`benchmarks-baseline.json` is committed to the repository. It contains the
reference CPU instruction costs for each benchmark:

```json
{
  "benchmarks": {
    "bench_apply_for_issue": {
      "cpu_insns": 2050000,
      "description": "..."
    }
  }
}
```

The [workflow](../.github/workflows/benchmark-regression.yml) captures Cargo
output in `bench-output.txt` and feeds it to the [Node checker](../scripts/check-benchmarks.js).
The checker compares each parsed name against the checked-out JSON. Only
explicit update mode writes the baseline. A push to main never refreshes it.

For example, if `bench_apply_for_issue` rises from 2,050,000 to 2,296,000
cpu_insns, the change is `(2,296,000 - 2,050,000) / 2,050,000 × 100 = +12%`.
This exceeds the default PR threshold. Exactly +10% passes.

## Updating the Baseline Intentionally

### Step 1 — Review before changing the reference

- [ ] Record base and candidate SHAs, workflow run links, command, features
  and raw output for both. Compare against the unchanged base JSON first.
- [ ] Compare `rustc -Vv`, `cargo -V`, `node -v`, SDK versions in `Cargo.lock`
  and build profile. Record runner image, OS, CPU model and architecture
  (`uname -a` and `lscpu` on Linux). Repeat on matched machines and toolchains
  if they differ.
- [ ] Confirm both runs succeeded and contain every expected name. Investigate
  missing or new rows and repeat unexpected changes before accepting them.
- [ ] In the PR, list old and new counts, percentage and rationale per changed
  row. Explain the benefit of any added cost, such as an extra write that
  prevents duplicate processing, and why the trade-off is acceptable.

### Step 2 — Renew from the reviewed candidate output

Save the complete candidate log as `bench-output.txt`. From the repository
root with the original baseline still in place, run the comparison first.

```bash
node scripts/check-benchmarks.js < bench-output.txt
```

After reviewing the differences, regenerate and inspect the diff.

```bash
BENCH_UPDATE=1 node scripts/check-benchmarks.js < bench-output.txt
git diff -- benchmarks-baseline.json
```

Update mode writes every parsed measurement and retains unmatched rows.
Exclude unrelated changes, describe new entries and refresh the provenance
comment if the reference environment changed.

### Step 3: Commit the updated baseline

```bash
git add benchmarks-baseline.json
git commit -m "bench: update baseline for <reason>"
```

Push the commit as part of your PR. CI will now compare against the new values.

Keep the baseline commit separate so reviewers can inspect the performance
decision independently of the implementation.

## Adjusting the Regression Threshold

The default threshold is **10%**. To change it for a local run:

```bash
cargo test --features testutils bench_ -- --nocapture 2>&1 \
  | BENCH_THRESHOLD=0.05 node scripts/check-benchmarks.js
```

To change it permanently, edit the `BENCH_THRESHOLD` default in
`scripts/check-benchmarks.js`:

```js
const REGRESSION_THRESHOLD = parseFloat(process.env.BENCH_THRESHOLD ?? '0.10');
```

## CI Workflow Details

The job is defined in `.github/workflows/benchmark-regression.yml`.

| Event | Behaviour on regression |
|---|---|
| Pull request | Job fails, PR is blocked from merging |
| Push to `main` | Job emits a `::warning` annotation, does **not** fail |

Raw benchmark output is uploaded as a GitHub Actions artifact
(`benchmark-output-<run_id>`) and retained for 14 days. You can download it
from the Actions tab to inspect the exact numbers produced by any CI run.

## Adding a New Benchmark

1. Add a `bench_<name>` test in a test module in `src/test.rs` (reset budget, call the operation, print
   `bench_<name>: <n> cpu_insns`).
2. Run the benchmarks locally and pipe through `BENCH_UPDATE=1` to add the new
   entry to `benchmarks-baseline.json`.
3. Commit both files.

The check script automatically skips baseline entries that have no matching
measurement (prints `MISSING`) and reports new measurements that have no
baseline entry as informational `NEW` lines.
