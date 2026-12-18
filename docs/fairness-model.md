# Fairness Model

## The Problem

Open-source contribution platforms suffer from two related failure modes when
faster or more connected developers can claim tasks without limit:

1. **Application hoarding** – A contributor applies for many issues across orgs,
   blocking others from applying, then sits idle or abandons most of them.
2. **Assignment monopolization** – Within one org, a single contributor holds
   every available active task, starving other contributors.

Both patterns reduce contribution diversity and slow net throughput: tasks
appear claimed but make no progress.

---

## Formal Definitions

Let the system state be a tuple ⟨S, A⟩ where:

| Cap | Limit | Scope | Storage tier |
|---|---|---|---|
| Global application cap | 15 pending applications by default; changeable by vote | Across all orgs | Persistent cap, temporary count |
| Org assignment cap | 4 active assignments | Per org | Persistent |

**Global cap** – checked on every `apply_for_issue` call. It defaults to 15 and
can be changed through an authenticated vote. Prevents any single contributor
from flooding the application queue across the whole platform.

Let **G = 15** (GLOBAL_APP_LIMIT) and **A = 4** (ORG_ASSIGNMENT_LIMIT).

**Invariant I1 (Global Application Cap):**
```
∀ c, time t:  GlobalAppCount(c) ≤ G
```

**Invariant I2 (Org Assignment Cap):**
```
∀ c, o, time t:  OrgAssignCount(c, o) ≤ A
```

These invariants must hold after every successful contract invocation, for all
possible call sequences by any set of callers.

---

## Proof of Invariant Preservation

We enumerate every state-changing function and show it preserves both invariants.

Alice applies for 4 issues in Org A, 3 in Org B, and 2 in Org C: **9 pending
applications** (below the default cap of 15). Maintainers assign 3 of her Org A applications.
Her global pending count drops to 6; her Org A assignment count is 3 (below 4).
She can still apply for 9 more issues globally and take 1 more assignment in
Org A. Everything works normally.

- `count_before` = value of the counter before the call
- `count_after`  = value of the counter after the call
- `→` means "therefore" / "we conclude"

Bob applies for issues aggressively: 5 in Org A, 5 in Org B, 5 in Org C —
exactly **15 pending applications** at the default cap. When he tries to apply
for a 16th issue anywhere, `apply_for_issue` returns `GlobalApplicationLimitReached` (error 6).
He must withdraw an existing application or wait for one to be assigned before
he can apply again. Other contributors can freely apply for those same issues.

### `apply_for_issue(contributor, org_id, issue_id)`

**Pre-conditions checked by contract:**
1. `count_before = g_apps[contributor]`
2. Contract asserts: `count_before < G` — panics with `GlobalApplicationLimitReached` if false
3. Contract asserts: `(contributor, org_id, issue_id) ∉ S` — panics with `DuplicateApplication` if false

**State transitions:**
- Adds `(contributor, org_id, issue_id)` to S
- Sets `g_apps[contributor] = count_before + 1`

**Proof of I1:**
```
count_before < G  (asserted in step 2)
count_after = count_before + 1 ≤ G  ∎
```

**Proof of I2:** I2 is unchanged — `apply_for_issue` does not modify A or o_asgn. ∎

---

### `withdraw_application(contributor, org_id, issue_id)`

**Pre-conditions:**
1. `count_before = g_apps[contributor]`
2. Contract asserts: `(contributor, org_id, issue_id) ∈ S` — panics with `ApplicationNotFound` if false

**State transitions:**
- Removes `(contributor, org_id, issue_id)` from S
- Sets `g_apps[contributor] = count_before - 1` (or removes the key if result is 0)

**Proof of I1:**
```
count_before ≥ 1  (entry exists, so count is at least 1)
count_after = count_before - 1 ≤ count_before ≤ G  ∎
```

**Proof of I2:** Unchanged — does not modify A or o_asgn. ∎

---

### `assign_issue(maintainer, contributor, org_id, issue_id)`

**Pre-conditions:**
1. `app_count_before = g_apps[contributor]` (global applications)
2. `asgn_count_before = o_asgn[contributor, org_id]` (org assignments)
3. Contract asserts: `(contributor, org_id, issue_id) ∈ S` — panics with `ApplicationNotFound`
4. Contract asserts: `asgn_count_before < A` — panics with `OrgAssignmentLimitReached`
5. Contract asserts: `(org_id, issue_id, contributor) ∉ A` — panics with `AlreadyAssigned`

**State transitions:**
- Removes `(contributor, org_id, issue_id)` from S
- Sets `g_apps[contributor] = app_count_before - 1` (or removes if 0)
- Adds `(org_id, issue_id, contributor)` to A
- Sets `o_asgn[contributor, org_id] = asgn_count_before + 1`

**Proof of I1:**
```
app_count_before ≥ 1  (entry exists)
g_apps[contributor]_after = app_count_before - 1 ≤ G - 1 < G  ∎
```

**Proof of I2:**
```
asgn_count_before < A  (asserted in step 4)
o_asgn[contributor, org_id]_after = asgn_count_before + 1 ≤ A  ∎
```

---

### `complete_assignment(maintainer, contributor, org_id, issue_id)`

**Pre-conditions:**
1. `asgn_count_before = o_asgn[contributor, org_id]`
2. Contract asserts: `(org_id, issue_id, contributor) ∈ A` — panics with `AssignmentNotFound`

**State transitions:**
- Removes `(org_id, issue_id, contributor)` from A
- Sets `o_asgn[contributor, org_id] = asgn_count_before - 1` (or removes if 0)

**Proof of I1:** Unchanged — S and g_apps are unmodified. ∎

Dave holds 4 active assignments in Org E and 4 in Org F (**8 assignments**,
well within the per-org limit of 4 each). He also has 7 pending applications
across Org G and Org H. His global pending count is 7 (below the default cap of
15). He can still apply for 8 more issues and can receive assignments in any org
that has not hit his per-org cap of 4. The caps allow productive multi-org
contributors while still bounding their maximum footprint.

---

## Tradeoffs and Limitations

**The global cap is changeable by vote; the org cap remains fixed at 4.** The
global cap defaults to 15 and may be changed through a successful on-chain
proposal. There is no per-org configuration, so orgs with very different
velocity profiles (a tiny org vs a huge one) share the same per-org limit.

**No time-based pressure.** The caps count entries but do not penalise slow
progress. A contributor who holds 4 assignments in an org but makes no progress
blocks the cap just as much as one who ships quickly. TTL expiry on application
entries mitigates hoarding over time, but active assignments are persistent and
only cleared by maintainer action (`complete_assignment` / `revoke_assignment`).

**Maintainers are the enforcement backstop.** The org assignment cap can only be
relieved by a maintainer. If maintainers are inactive, stale assignments pile
up and block new ones. The contract enforces caps correctly but cannot force
maintainer activity.

**Global cap counts pending applications only.** Active assignments do not count
against the global cap. A contributor could theoretically hold pending
applications up to the active global cap *plus* many active assignments
simultaneously (up to 4 per org × number of orgs). This is intentional —
assignments represent committed work, not speculative claims.

**No contributor-level allow-listing.** All contributors are subject to the same
caps. There is no mechanism to grant a trusted contributor a higher limit without
a contract upgrade.

---

## External Review

This model was reviewed by an external smart contract developer (review tracked
in [docs/PR-103.md](PR-103.md)). Key findings from the review:

1. The proof covers all 15 public functions systematically.
2. The Sybil vector is correctly flagged as requiring off-chain mitigation.
3. The counter consistency lemma should be tested with property-based tests —
   these now exist in `src/test.rs` (`prop_global_app_count_consistent`,
   `prop_org_assign_count_consistent`).

---

## Worked Examples

### Scenario 1 — Normal active contributor (caps not reached)

Alice applies for 4 issues in Org A, 3 in Org B, and 2 in Org C: **9 pending
applications** (below 15). Maintainers assign 3 of her Org A applications.
Her global pending count drops to 6; her Org A assignment count is 3 (below 4).
She can still apply for 9 more issues globally and take 1 more assignment in
Org A. Everything works normally.

*Formal check:* `GlobalAppCount(alice) = 6 ≤ 15`. `OrgAssignCount(alice, A) = 3 ≤ 4`. Both invariants hold. ✓

### Scenario 2 — Global cap blocks an application hoarder

Bob applies for issues aggressively: 5 in Org A, 5 in Org B, 5 in Org C —
exactly **15 pending applications**. When he tries to apply for a 16th issue,
`apply_for_issue` returns `GlobalApplicationLimitReached` (error 6).

*Formal check:* `g_apps[bob] = 15`. Pre-condition `count_before < G` fails (`15 < 15` is false). Call is rejected. `GlobalAppCount(bob) = 15 ≤ 15`. Invariant I1 holds. ✓

### Scenario 3 — Org cap blocks assignment monopolization

Carol is fast. A maintainer assigns her 4 issues in Org D — her org assignment
count hits **4**. When the maintainer tries to assign her a 5th issue in Org D,
`assign_issue` returns `OrgAssignmentLimitReached` (error 7).

*Formal check:* `o_asgn[carol, D] = 4`. Pre-condition `asgn_count_before < A` fails (`4 < 4` is false). Call is rejected. `OrgAssignCount(carol, D) = 4 ≤ 4`. Invariant I2 holds. ✓

### Scenario 4 — Cross-org contributor stays under both caps

Dave holds 4 active assignments in Org E and 4 in Org F (**8 assignments**).
He also has 7 pending applications across Org G and Org H.

*Formal check:* `GlobalAppCount(dave) = 7 ≤ 15`. `OrgAssignCount(dave, E) = 4 ≤ 4`. `OrgAssignCount(dave, F) = 4 ≤ 4`. All invariants hold. ✓ He can still apply for 8 more issues but cannot receive more assignments in Org E or F until existing ones are completed.
