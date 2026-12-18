# WorkloadGovernor

[![codecov](https://codecov.io/gh/FaveTeamz/workload-governor/branch/main/graph/badge.svg?token=CODECOV_TOKEN)](https://codecov.io/gh/FaveTeamz/workload-governor)
[![Backend Coverage](https://codecov.io/gh/FaveTeamz/workload-governor/branch/main/graph/badge.svg?flag=backend)](https://codecov.io/gh/FaveTeamz/workload-governor)
[![Frontend Coverage](https://codecov.io/gh/FaveTeamz/workload-governor/branch/main/graph/badge.svg?flag=frontend)](https://codecov.io/gh/FaveTeamz/workload-governor)
[![Contract Coverage](https://codecov.io/gh/FaveTeamz/workload-governor/branch/main/graph/badge.svg?flag=contract)](https://codecov.io/gh/FaveTeamz/workload-governor)
![Mutation Score](https://img.shields.io/badge/mutation%20score-75%25-orange)

A production-ready Soroban smart contract for the **AlignmentDrips Wave** platform on the Stellar network.

## Purpose

WorkloadGovernor enforces structural fairness caps on developer workloads across open-source organizations:

- **Global cap**: max 15 pending applications per contributor across all orgs by default; changeable by an on-chain vote
- **Org cap**: max 4 active assignments per contributor per organization

This prevents a small group of faster developers from monopolizing open-source tasks.

## Contract Functions

| Function | Caller | Description |
|---|---|---|
| `initialize(admin)` | Admin | One-time contract setup |
| `register_maintainer(admin, maintainer, org_id)` | Admin | Authorize a maintainer for an org |
| `deregister_maintainer(admin, maintainer, org_id)` | Admin | Revoke a maintainer's authorization for an org |
| `upgrade(new_wasm_hash)` | Admin | Upgrade the contract WASM |
| `migrate_v1_to_v2(admin)` | Admin | Migrate legacy schema v1 and store schema v2 |
| `get_schema_version()` | Anyone | Read the persisted schema version (legacy fallback: v1) |
| `propose_global_application_cap(admin, proposal_id, new_cap, deadline_ledger)` | Admin | Create a cap-change proposal |
| `vote_on_cap_proposal(voter, proposal_id, approve)` | Voter | Cast one authenticated yes/no vote |
| `execute_cap_proposal(proposal_id)` | Anyone | Apply a proposal with more yes than no votes |
| `get_global_application_limit()` | Anyone | Query the active global cap |
| `get_cap_proposal(proposal_id)` | Anyone | Query proposal status and vote tallies |
| `apply_for_issue(contributor, org_id, issue_id)` | Contributor | Submit a pending application |
| `withdraw_application(contributor, org_id, issue_id)` | Contributor | Cancel a pending application |
| `assign_issue(maintainer, contributor, org_id, issue_id)` | Maintainer | Convert application to assignment |
| `complete_assignment(maintainer, contributor, org_id, issue_id)` | Maintainer | Mark assignment completed |
| `revoke_assignment(maintainer, contributor, org_id, issue_id)` | Maintainer | Cancel an active assignment |
| `extend_application_ttl(contributor, org_id, issue_id)` | Anyone | Bump TTL for a pending application |
| `get_global_application_count(contributor)` | Anyone | Query global app count |
| `get_org_assignment_count(contributor, org_id)` | Anyone | Query org assignment count |
| `has_applied(contributor, org_id, issue_id)` | Anyone | Check if application exists |
| `is_assigned(contributor, org_id, issue_id)` | Anyone | Check if assignment is active |
| `get_contributor_snapshot(contributor, org_ids)` | Anyone | Atomic snapshot of global count + per-org assignment counts (≤10 orgs) |

## Error Codes

| Code | Variant | Trigger |
|---|---|---|
| 1 | `AlreadyInitialized` | `initialize` called twice |
| 2 | `NotInitialized` | State-changing call before `initialize` |
| 3 | `UnauthorizedAdmin` | Wrong admin credentials, or `accept_admin` caller doesn't match pending admin |
| 4 | `UnauthorizedMaintainer` | Maintainer not registered for org |
| 5 | `UnauthorizedContributor` | Auth failure on contributor call |
| 6 | `GlobalApplicationLimitReached` | Contributor reached the active global cap |
| 7 | `OrgAssignmentLimitReached` | Contributor has 4 active assignments in org |
| 8 | `DuplicateApplication` | Same (contributor, org, issue) applied twice |
| 9 | `ApplicationNotFound` | Application does not exist |
| 10 | `AssignmentNotFound` | Assignment does not exist |
| 11 | `AlreadyAssigned` | Issue already has an active assignment |
| 12 | `CapProposalAlreadyExists` | Proposal identifier is already in use |
| 13 | `CapProposalNotFound` | Proposal does not exist |
| 14 | `AlreadyVoted` | Voter already voted on proposal |
| 15 | `ProposalExpired` | Call is after the inclusive deadline ledger |
| 16 | `ProposalNotApproved` | Yes votes do not exceed no votes |
| 17 | `CapProposalAlreadyExecuted` | Proposal has already executed |
| 18 | `InvalidGlobalApplicationCap` | Proposed cap is zero |
| 19 | `InvalidProposalDeadline` | Deadline is before the current ledger |
| 20 | `SchemaVersionMismatch` | The current schema is not eligible for v1-to-v2 migration |

## Storage Design

| Category | Tier | Key | Value |
|---|---|---|---|
| Global App Count | Temporary (Wave TTL) | `("g_apps", contributor)` | `u32` |
| App Entry | Temporary (Wave TTL) | `("app", contributor, org_id, issue_id)` | `bool` |
| App Index | Temporary (Wave TTL) | `("app_idx", contributor)` | `Vec<(Symbol, u32)>` |
| Admin | Persistent | `"admin"` | `Address` |
| Pending Admin | Persistent | `"p_admin"` | `Address` |
| Maintainer | Persistent | `("maint", maintainer, org_id)` | `bool` |
| Org Assignment Count | Persistent | `("o_asgn", contributor, org_id)` | `u32` |
| Assignment Entry | Persistent | `("asgn", org_id, issue_id, contributor)` | `bool` |
| Global Application Cap | Persistent | `"g_cap"` | `u32` |
| Cap Proposal | Persistent | `("cap_prop", proposal_id)` | `CapProposal` |
| Cap Proposal Ballot | Persistent | `("ballot", proposal_id, voter)` | `bool` |
| Schema Version | Persistent | `"schema"` | `u32` |

All ten key prefixes are distinct — zero key collision guarantee.

## Documentation

| Document | Description |
|---|---|
| [docs/contributor-guide.md](docs/contributor-guide.md) | Full contributor onboarding: prerequisites, local dev setup, test suites, apply→assign→complete workflow, fuzz testing, troubleshooting |
| [docs/video-scripts/quickstart.md](docs/video-scripts/quickstart.md) | 10-minute developer quickstart video script and companion text guide |
| [docs/admin-guide.md](docs/admin-guide.md) | Admin operational procedures: initialisation, maintainer onboarding/offboarding, upgrades |
| [docs/storage-design.md](docs/storage-design.md) | Storage key patterns, TTL semantics, and collision-free proof |
| [docs/error-reference.md](docs/error-reference.md) | All contract error codes with causes, resolutions, and example scenarios |
| [docs/api-reference.md](docs/api-reference.md) | Complete REST API reference with request/response examples |
| [docs/testing.md](docs/testing.md) | Testing guide — all test layers, how to run them, and CI pipeline map |
| [docs/runbooks/admin-key-rotation.md](docs/runbooks/admin-key-rotation.md) | Emergency admin key rotation procedure |

## Architecture Decision Records

Key design decisions are documented in [docs/adr/](docs/adr/).

| ADR | Title | Status |
|-----|-------|--------|
| [ADR-001](docs/adr/ADR-001-soroban-over-evm.md) | Use Soroban (Stellar) Instead of an EVM-Compatible Chain | Accepted |
| [ADR-002](docs/adr/ADR-002-global-cap-15.md) | Set the Global Pending Application Cap at 15 | Accepted |
| [ADR-003](docs/adr/ADR-003-temporary-storage-applications.md) | Use Temporary Storage for Pending Applications | Accepted |
| [ADR-004](docs/adr/ADR-004-postgresql-over-sqlite.md) | Use PostgreSQL Instead of SQLite for the Backend Database | Accepted |
| [ADR-005](docs/adr/ADR-005-nextjs-frontend.md) | Use Next.js for the Frontend | Accepted |
| [ADR-006](docs/adr/ADR-006-two-step-admin-transfer.md) | Use a Two-Step Propose/Accept Pattern for Admin Transfer | Accepted |
| [ADR-008](docs/adr/ADR-008-multisig-governance.md) | Multi-signature Threshold Governance for Emergency Cap Modifications | Accepted |
| [ADR-009](docs/adr/ADR-009-indexer-event-deduplication.md) | Composite Unique Constraint and Checkpoint Table for Event Indexer Deduplication | Accepted |

## Operations

Step-by-step operator runbooks for production scenarios:

| Runbook | Description |
|---|---|
| [docs/runbooks/contract-upgrade.md](docs/runbooks/contract-upgrade.md) | Build, optimize, upload WASM, call `upgrade` |
| [docs/runbooks/admin-key-rotation.md](docs/runbooks/admin-key-rotation.md) | Two-step admin key transfer procedure |
| [docs/runbooks/cap-emergency-increase.md](docs/runbooks/cap-emergency-increase.md) | Governance vote + contract upgrade to raise contributor caps |
| [docs/runbooks/incident-response.md](docs/runbooks/incident-response.md) | What to do when a bug is found post-deploy (freeze strategy included) |
| [docs/runbooks/protocol-upgrade.md](docs/runbooks/protocol-upgrade.md) | Stellar protocol rehearsal, Mainnet health checks, RPC failover, and rollback |

## Building

Requires Rust stable with `wasm32v1-none` target and Stellar CLI (Soroban SDK v22+ compatible):

```bash
# Install the Stellar CLI and wasm32v1-none target
rustup target add wasm32v1-none
cargo install --locked stellar-cli

# Build the WASM contract
stellar contract build

# Or manually via cargo
cargo build --target wasm32v1-none --release

# Optimize (required before mainnet deployment)
stellar contract optimize --wasm target/wasm32v1-none/release/workload_governor.wasm
```

### Binary Size

| Build | Size |
|---|---|
| Unoptimized (`cargo build --release`) | ~28 KB |
| Optimized (`stellar contract optimize`) | < 20 KB (target) |

The release profile is pre-configured with `opt-level = 'z'` and `lto = true` in `Cargo.toml` to meet the 64 KB contract size limit.

## Testing

```bash
# All tests (unit + property-based)
cargo test --features testutils

# Property-based tests only
cargo test --features testutils prop_

# Unit tests only
cargo test --features testutils unit_
```

## Fuzz Testing

Fuzz targets live in `fuzz/fuzz_targets/` and require a nightly Rust toolchain plus `cargo-fuzz`.

```bash
# Install cargo-fuzz (nightly required)
rustup install nightly
cargo install cargo-fuzz --locked

# Build all fuzz targets
cargo +nightly fuzz build

# Run a target for 10 minutes
cargo +nightly fuzz run fuzz_apply      -- -max_total_time=600
cargo +nightly fuzz run fuzz_assign     -- -max_total_time=600
cargo +nightly fuzz run fuzz_batch_apply -- -max_total_time=600
cargo +nightly fuzz run fuzz_lifecycle  -- -max_total_time=600

# Run with pre-seeded corpus
cargo +nightly fuzz run fuzz_apply fuzz/corpus/fuzz_apply -- -max_total_time=600
cargo +nightly fuzz run fuzz_lifecycle fuzz/corpus/fuzz_lifecycle -- -max_total_time=600
```

| Target | Description |
|---|---|
| `fuzz_apply` | Random `contributor`, `org_id`, `issue_id` → `apply_for_issue` |
| `fuzz_assign` | Random inputs → `assign_issue`, `complete_assignment`, `revoke_assignment` |
| `fuzz_batch_apply` | Vec of random `issue_id`s applied in batch, enforces ≤15 global cap |
| `fuzz_withdraw` | apply → withdraw counter invariant; double-withdraw safety |
| `fuzz_revoke` | apply → assign → revoke org-count invariant |
| `fuzz_lifecycle` | Full lifecycle: apply → withdraw → assign → complete / revoke; three invariants checked after every step: `global_count ≤ 15`, `org_count ≤ cap`, applied and assigned are mutually exclusive |
| `fuzz_xdr_envelope` | Arbitrary/malformed byte buffers fed into the XDR decoder; verifies no unexpected panic or memory violation occurs during `TransactionEnvelope` decoding (binary and base64 paths) |

Any corpus inputs that triggered bugs are committed to `fuzz/corpus/`.

### Corpus Generation

Hand-crafted seed inputs covering known edge cases (u32::MAX issue IDs, max-length org symbols, duplicate detection, cap boundaries) are committed to `fuzz/corpus/`. To regenerate them:

```bash
python3 scripts/generate-corpus.py          # writes to fuzz/corpus/
python3 scripts/generate-corpus.py --corpus-dir /tmp/fresh-corpus   # custom dir
```

The script is idempotent — re-running overwrites existing seeds with the canonical values and leaves any fuzzer-discovered inputs untouched.

## Mutation Testing

[cargo-mutants](https://mutants.rs) is used to verify that the test suite catches logic errors in the contract.

```bash
# Install cargo-mutants
cargo install cargo-mutants --locked

# Run against contract source (takes several minutes)
cargo mutants --features testutils -- src/lib.rs

# Generate the HTML + text report
node scripts/mutation-report.js mutants.out/
# text-only summary:
node scripts/mutation-report.js --text-only
# enforce 90% threshold (exits non-zero if below):
node scripts/mutation-report.js --threshold=90 --text-only
```

The mutation score badge in this README reflects the last recorded run. After adding or changing tests, re-run `cargo mutants` and update `mutants.out/` to refresh the badge.

| File | Recorded score | Target |
|---|---|---|
| `src/lib.rs` | 75% (21/28 caught) | ≥ 90% |

## Benchmarking

```bash
# Run benchmark tests (prints CPU/memory usage to stdout)
cargo test --features testutils bench_

# Capture output for documentation
cargo test --features testutils bench_ 2>&1 | tee benchmarks.txt
```

## Development & Makefile Targets

Standardized targets in the root `Makefile` simplify local development and testing:

| Command | Description |
|---|---|
| `make setup` | Install backend, frontend, and rust dependencies |
| `make build-all` | Compile smart contract, backend, and frontend |
| `make test-all` | Run all test suites across contract, backend, and frontend |
| `make test-contract` | Run contract unit tests and verify storage key collision freedom |
| `make lint-all` | Run formatters and linters across contract, backend, and frontend |
| `make dev` | Launch backend and frontend dev servers concurrently with hot reload |
| `make help` | Display dynamic list of all Makefile targets and descriptions |

Run `make help` in your terminal for the full list of targets and tunables.

## Deploying

```bash
# Deploy to testnet
stellar contract deploy \
  --wasm target/wasm32v1-none/release/workload_governor.wasm \
  --network testnet \
  --source <your-account>

# Initialize
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  --source <admin-account> \
  -- initialize \
  --admin <ADMIN_ADDRESS>
```

## Design System

The frontend ships a token-driven design system consumed by all UI components.

| Artifact | Location |
|---|---|
| Design tokens (JSON) | [`frontend/src/tokens.json`](frontend/src/tokens.json) |
| CSS custom properties | [`frontend/src/tokens.css`](frontend/src/tokens.css) |
| Component library | [`frontend/src/components/`](frontend/src/components/) |
| Storybook stories | [`frontend/src/stories/`](frontend/src/stories/) |

### Running Storybook

```bash
cd frontend
npm run storybook        # dev server at http://localhost:6006
npm run build-storybook  # static build → storybook-static/
```

Components covered: **Button** (primary / secondary / ghost), **Badge** (5 semantic variants), **Card**, **Modal**, **Table**, **Gauge**.  
Dark mode is driven by `@media (prefers-color-scheme: dark)` CSS custom properties — no extra dependency required.

## Status

| Check | Endpoint | Dashboard |
|---|---|---|
| Backend health | `GET /api/health` | [Route 53 Health Checks](https://console.aws.amazon.com/route53/healthchecks/home) |
| Frontend | ALB root `/` | [Route 53 Health Checks](https://console.aws.amazon.com/route53/healthchecks/home) |
| Horizon network | `GET /api/health/network` | [Route 53 Health Checks](https://console.aws.amazon.com/route53/healthchecks/home) |

SLA target: **99.5% monthly uptime**. Alerts are sent to the `devops-alerts` SNS topic after 2 consecutive failures. Availability alarms fire when the 1-hour average drops below 99.5%.

## License

Apache-2.0

