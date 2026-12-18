# Storage Design

WorkloadGovernor uses three Soroban storage tiers and ten distinct key prefixes to manage contract state.

## Storage Tiers

| Tier | Purpose | Survival |
|---|---|---|
| **Temporary** | Application state scoped to the current Wave | Expires when TTL reaches 0; can be bumped |
| **Persistent** | Admin, maintainer authorisation, assignment state, org caps | Survives until contract is archived |
| **Instance** | Contract instance entry | Bumped on every state-changing call (~30 days) |

## Key Patterns

## XDR Prefix Footprint

An XDR-encoded `ScVal::Symbol` contains a 4-byte discriminant, a 4-byte string length, and string data padded to a 4-byte boundary. Therefore a 1–4 character prefix occupies 12 bytes, while a 5–8 character prefix occupies 16 bytes. Other tuple fields and tuple framing are unchanged by these prefix substitutions.

| Storage key | Previous prefix | Previous bytes | Active prefix | Active bytes | Saved per key |
|---|---:|---:|---:|---:|---:|
| Global application count | `g_apps` | 16 | `g` | 12 | 4 |
| Application entry | `app` | 12 | `a` | 12 | 0 |
| Admin | `admin` | 16 | `d` | 12 | 4 |
| Maintainer | `maint` | 16 | `m` | 12 | 4 |
| Org assignment count | `o_asgn` | 16 | `o` | 12 | 4 |
| Assignment entry | `asgn` | 12 | `s` | 12 | 0 |
| Migration flag | `mig_v2` | 16 | `v` | 12 | 4 |
| Multi-sig threshold | `ms_thr` | 16 | `t` | 12 | 4 |
| Multi-sig signers | `ms_sig` | 16 | `u` | 12 | 4 |
| Governance proposal | `prop` | 12 | `p` | 12 | 0 |
| Governance vote | `vote` | 12 | `w` | 12 | 0 |
| Global cap override | `g_cap` | 16 | `c` | 12 | 4 |
| Proposal counter | `p_ctr` | 16 | `r` | 12 | 4 |
| Admin action nonce | `adm_nc` | 16 | `n` | 12 | 4 |

The profile measures the serialized prefix component, not the entire ledger-key envelope. The maximum saving is 4 bytes per key because XDR padding makes every symbol from 1 through 4 characters the same encoded size. Shorter names than four characters do not reduce the serialized size further.

The proposed two- and three-character prefixes occupy the same 12 bytes as the active one-character prefixes. Keeping the active prefixes preserves the identities of entries already written under this schema.

**Upgrade compatibility:** A prefix is part of the storage key identity. This change is not compatible with existing deployed state by itself: persistent entries written with the old prefixes require an explicit storage migration before upgrading, and pending temporary entries must be allowed to expire or migrated consistently. Do not upgrade a live instance to this schema without that migration.

### 1 — Global Application Count

| Field | Value |
|---|---|
| Tier | Temporary |
| Key type | `(Symbol, Address)` |
| Prefix | `"g"` |
| Value | `u32` |
| TTL | `APP_TTL_LEDGERS` = 17 280 ledgers (~24 h) |

**Purpose:** Tracks how many pending applications a contributor holds across all organisations. Capped at the active global cap, which defaults to `GLOBAL_APP_LIMIT = 15`.

**Example key:**
```
("g", GBFZB...XK2Q)
```

**Example value:** `3`

When the count drops to zero the entry is removed. On every application submission or TTL-extension call the TTL is refreshed to `APP_TTL_LEDGERS`.

---

### 2 — Per-Issue Application Entry

| Field | Value |
|---|---|
| Tier | Temporary |
| Key type | `(Symbol, Address, Symbol, u32)` |
| Prefix | `"a"` |
| Value | `bool` (always `true`, presence sentinel) |
| TTL | `APP_TTL_LEDGERS` = 17 280 ledgers (~24 h) |

**Purpose:** Records that contributor `C` has applied to issue `I` in org `O`. Reading the key and getting `None` / `false` means no pending application exists.

**Example key:**
```
("a", GBFZB...XK2Q, "stellar-org", 42)
```

**Example value:** `true`

---

### 3 — Application Index

| Field | Value |
|---|---|
| Tier | Temporary |
| Key type | `(Symbol, Address)` |
| Prefix | `"app_idx"` |
| Value | `Vec<(Symbol, u32)>` |
| TTL | `APP_TTL_LEDGERS` = 17 280 ledgers (~24 h) |

**Purpose:** Maintains an enumerable list of all `(org_id, issue_id)` pairs for which a contributor has a pending application. Enables the `get_pending_applications` query to return a complete list without requiring an off-chain event index.

The index is updated atomically with the per-issue application entry on every `apply_for_issue`, `withdraw_application`, and `assign_issue` call. It shares the same TTL as the per-issue entries and is extended by `extend_application_ttl` — the three temporary entries for a contributor always expire together.

**Example key:**
```
("app_idx", GBFZB...XK2Q)
```

**Example value:** `[("stellar-org", 42), ("rust_libs", 7)]`

When the contributor's last application is withdrawn or assigned, the index entry is removed entirely rather than left as an empty Vec.

---

### 4 — Admin Address

| Field | Value |
|---|---|
| Tier | Persistent |
| Key type | `Symbol` |
| Prefix | `"d"` |
| Value | `Address` |

**Purpose:** Stores the single admin `Address` set during `initialize`. Reading `None` is the initialisation guard — it means the contract has not been set up yet.

**Example key:**
```
"d"
```

**Example value:** `GCEZW...SJ3P` (Stellar address)

---

### 5 — Maintainer Registration

| Field | Value |
|---|---|
| Tier | Persistent |
| Key type | `(Symbol, Address, Symbol)` |
| Prefix | `"m"` |
| Value | `bool` (always `true`, presence sentinel) |

**Purpose:** Records that address `M` is an authorised maintainer for org `O`. The write is idempotent.

**Example key:**
```
("m", GABC1...9KLM, "stellar-org")
```

**Example value:** `true`

---

### 6 — Org Assignment Count

| Field | Value |
|---|---|
| Tier | Persistent |
| Key type | `(Symbol, Address, Symbol)` |
| Prefix | `"o"` |
| Value | `u32` |

**Purpose:** Tracks how many active assignments contributor `C` holds within org `O`. Capped at the effective org cap (default `ORG_ASSIGNMENT_LIMIT = 4`, overridable via `set_org_cap`). Entry is removed when count reaches zero.

**Example key:**
```
("o", GBFZB...XK2Q, "stellar-org")
```

**Example value:** `2`

---

### 7 — Active Assignment Entry

| Field | Value |
|---|---|
| Tier | Persistent |
| Key type | `(Symbol, Symbol, u32, Address)` |
| Prefix | `"s"` |
| Value | `bool` (always `true`, presence sentinel) |

**Purpose:** Records that contributor `C` is actively assigned to issue `I` in org `O`. Key order is `(org_id, issue_id, contributor)` so lookups by issue are efficient.

**Example key:**
```
("s", "stellar-org", 42, GBFZB...XK2Q)
```

**Example value:** `true`

---

### 7 — Global Application Cap

| Field | Value |
|---|---|
| Tier | Persistent |
| Key type | `Symbol` |
| Prefix | `"g_cap"` |
| Value | `u32` |

**Purpose:** Stores the active global application cap after a governance proposal executes. If absent, reads fall back to the legacy value of 15, so existing contract deployments retain their behavior.

---

### 8 — Cap Proposal

| Field | Value |
|---|---|
| Tier | Persistent |
| Key type | `(Symbol, u32)` |
| Prefix | `"cap_prop"` |
| Value | `CapProposal` |

**Purpose:** Stores a proposed cap, its inclusive deadline ledger, yes/no tallies, and whether it has been executed.

---

### 9 — Cap Proposal Ballot

| Field | Value |
|---|---|
| Tier | Persistent |
| Key type | `(Symbol, u32, Address)` |
| Prefix | `"ballot"` |
| Value | `bool` (always `true`, presence sentinel) |

**Purpose:** Prevents an address from voting more than once on a proposal.

---

### 10 — Schema Version

| Field | Value |
|---|---|
| Tier | Persistent |
| Key type | `Symbol` |
| Prefix | `"schema"` |
| Value | `u32` |

**Purpose:** Identifies the persisted storage schema independently of the deployed WASM version. A missing marker reads as legacy schema v1; initialization and a successful v1-to-v2 migration store version 2.

---

## TTL Semantics

### Why temporary storage for applications?

Applications are scoped to an AlignmentDrips **Wave** — a time-bounded funding round. When a Wave ends, all pending applications should cease to exist automatically without requiring an explicit cleanup transaction. Temporary storage on Soroban expires when its TTL reaches ledger 0, giving exactly this behaviour for free.

- TTL is set to `APP_TTL_LEDGERS = 17_280` ledgers (≈ 24 hours at 5 s/ledger).
- This constant is designed to match the Wave duration and must satisfy `APP_TTL_MIN ≤ value ≤ APP_TTL_MAX` (platform cap: 535 000 ledgers).
- Anyone can call `extend_application_ttl` to bump an application within a live Wave.
- Both the Global Application Count (key #1) and the per-issue Application Entry (key #2) are temporary — they expire together, keeping the global counter consistent.

### Why persistent storage for assignments and admin?

Assignments represent contractual obligations between a contributor and a maintainer. They must survive beyond a single Wave and must not disappear due to ledger-level TTL expiry. The same reasoning applies to the admin address and maintainer registrations: these are governance records that must be durable. Persistent entries in Soroban remain indefinitely as long as the contract instance itself is alive (bumped every `INSTANCE_TTL_LEDGERS / 2` ledgers).

---

## TTL Expiry Scenarios

This section documents edge-case behaviour when temporary storage entries expire before normal workflow completion.

### Scenario A — Application entry expires before assignment

**Setup:** Contributor `C` applies to issue `I` in org `O`. No one calls `extend_application_ttl`. 17 280 ledgers elapse and the Wave ends.

**What happens at expiry:**

1. The per-issue application entry `("app", C, O, I)` is deleted by the Soroban host when its TTL reaches 0.
2. The global count entry `("g_apps", C)` shares the same TTL — it also expires, resetting the counter to 0 from the host's perspective.
3. `has_applied(C, O, I)` returns `false`.
4. `get_global_application_count(C)` returns `0` (key absent → default).

**Consequences:**

- The contributor is automatically unblocked for the next Wave — no explicit cleanup needed.
- No assignment was created, so no persistent storage is affected.
- There is no `CounterInconsistency` risk because the `"o_asgn"` key (persistent) was never written in this path.

**Code path in `src/storage.rs`:**
```rust
// get_global_app_count returns 0 when key is absent
env.storage().temporary().get(&key).unwrap_or(0)

All ten prefixes are distinct `symbol_short!` values:

| # | Prefix | Rust literal |
|---|---|---|
| 1 | `g_apps` | `symbol_short!("g_apps")` |
| 2 | `app` | `symbol_short!("app")` |
| 3 | `admin` | `symbol_short!("admin")` |
| 4 | `maint` | `symbol_short!("maint")` |
| 5 | `o_asgn` | `symbol_short!("o_asgn")` |
| 6 | `asgn` | `symbol_short!("asgn")` |
| 7 | `g_cap` | `symbol_short!("g_cap")` |
| 8 | `cap_prop` | `symbol_short!("cap_prop")` |
| 9 | `ballot` | `symbol_short!("ballot")` |
| 10 | `schema` | `symbol_short!("schema")` |

**Live queries** add `deleted_at IS NULL`. That predicate is exported as
`ACTIVE_APPLICATION_FILTER` from `backend/src/applicationRetention.ts`, and it is
applied in the contributor, issue and org routes and in `issueService`.

Soroban serialises tuple keys as a sequence of `ScVal` elements. Two keys `K₁` and `K₂` can collide only if they serialise to the same byte sequence. Because every key begins with its prefix symbol, a necessary condition for collision is that two keys share the same prefix. All ten prefix strings are distinct. Within each category, the remaining fields uniquely identify the logical record, so no two distinct logical records within the same category can collide either. Therefore the ten key patterns are globally collision-free. ∎

**Rollback:** the down migration removes the columns, the index and the archive table.
It refuses to run while `applications_archive` still has rows, so archived history is
never discarded or put back as live data by accident. Export the archive first.
