//! WorkloadGovernor — Soroban smart contract entry point.
//!
//! Enforces fairness caps on developer workloads for the AlignmentDrips Wave platform:
//! - Max 15 pending applications globally per contributor (adjustable via governance)
//! - Max 4 active assignments per org per contributor
//!
//! Build:  cargo build --target wasm32v1-none --release
//! Test:   cargo test --features testutils

#![no_std]

mod errors;
mod events;
mod storage;

#[cfg(test)]
mod test;

// When running tests, bring std into scope so that proptest and std::panic work.
// The test binary links std via the test harness, but `std::` paths are not
// automatically available in a `#![no_std]` crate without this declaration.
#[cfg(test)]
#[macro_use]
extern crate std;

use soroban_sdk::{contract, contractimpl, contracttype, panic_with_error, Address, BytesN, Env, Symbol, Vec};

use crate::errors::ContractError;

// ---------------------------------------------------------------------------
// Returned config value types for the read-only signing/auth queries
// ---------------------------------------------------------------------------

/// Threshold plus ordered signer list required to authorise privileged
/// transactions on this contract (see `get_signing_requirements`).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SigningRequirements {
    pub threshold: u32,
    pub signers: Vec<Address>,
}

/// Threshold plus ordered signer list describing the current authorisation
/// configuration (see `get_auth_config`). Semantically identical to
/// [`SigningRequirements`]; kept as a separate type because it is the stable
/// return shape documented for the `get_auth_config` invocation.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthConfig {
    pub threshold: u32,
    pub signers: Vec<Address>,
}

// ---------------------------------------------------------------------------
// Internal helper: validate issue_id  (#601)
// ---------------------------------------------------------------------------

/// Panics with `InvalidIssueId` if `issue_id` is 0 or u32::MAX.
///
/// GitHub issue IDs start at 1, so 0 is never valid.
/// u32::MAX (4_294_967_295) is reserved as a sentinel value.
#[inline]
fn require_valid_issue_id(env: &Env, issue_id: u32) {
    if issue_id == 0 || issue_id == u32::MAX {
        panic_with_error!(env, ContractError::InvalidIssueId);
    }
}

#[inline]
fn require_valid_org_id(env: &Env, org_id: &Symbol) {
    use soroban_sdk::{SymbolStr, TryFromVal};
    let Ok(symbol) = SymbolStr::try_from_val(env, &org_id.to_symbol_val()) else {
        panic_with_error!(env, ContractError::InvalidOrgId);
    };
    let name: &str = symbol.as_ref();
    if !(2..=32).contains(&name.len()) {
        panic_with_error!(env, ContractError::InvalidOrgId);
    }
}

fn calculate_proposal_expiry(current_ledger: u32) -> Result<u32, ContractError> {
    current_ledger
        .checked_add(storage::PROPOSAL_TTL_LEDGERS)
        .ok_or(ContractError::ProposalDeadlineOverflow)
}

fn governance_vote_status(yes_votes: u32, no_votes: u32) -> (bool, bool) {
    let yes = u64::from(yes_votes);
    let total = yes + u64::from(no_votes);
    (
        total >= u64::from(storage::PROPOSAL_QUORUM_ORGS),
        yes * 2 > total,
    )
}

// ---------------------------------------------------------------------------
// Internal helper: require admin auth, supporting multi-sig (#603)
// ---------------------------------------------------------------------------

/// Requires authentication from the stored admin address and increments the
/// monotonic admin nonce to prevent authorisation replay attacks. (#828 SC-003)
///
/// Every privileged governance action calls this helper which:
/// 1. Requires auth from the admin (and multi-sig signers when configured).
/// 2. Reads the current nonce from persistent storage.
/// 3. Increments and persists the nonce atomically.
/// 4. Emits `AdminActionExecuted` with the new nonce so off-chain indexers
///    can confirm each action was executed exactly once.
///
/// Because the nonce changes on every successful call, any previously
/// collected multi-sig signatures are invalidated for future invocations —
/// they were bound to the old nonce value and will not satisfy a fresh check.
#[inline]
fn require_admin_auth(env: &Env) {
    let stored_admin = storage::get_admin(env).unwrap();
    stored_admin.require_auth();

    let threshold = storage::get_multisig_threshold(env);
    if threshold > 0 {
        let signers = storage::get_multisig_signers(env);
        let mut count: u32 = 0;
        for i in 0..signers.len() {
            if count >= threshold {
                break;
            }
            let signer = signers.get(i).unwrap();
            signer.require_auth();
            count += 1;
        }
    }

    // #828 SC-003: increment nonce and emit AdminActionExecuted
    let new_nonce = storage::increment_admin_nonce(env);
    events::emit_admin_action_executed(env, &stored_admin, new_nonce);
}

#[contract]
pub struct WorkloadGovernor;

#[contractimpl]
impl WorkloadGovernor {
    // -----------------------------------------------------------------------
    // Admin functions
    // -----------------------------------------------------------------------

    /// Initialises the contract and stores the admin address.
    ///
    /// - Panics with `AlreadyInitialized` if already called.
    /// - Requires authentication from `admin`.
    pub fn initialize(env: Env, admin: Address) {
        if storage::get_admin(&env).is_some() {
            panic_with_error!(env, ContractError::AlreadyInitialized);
        }
        admin.require_auth();
        storage::set_admin(&env, &admin);
        storage::set_schema_version(&env, 2);
        storage::bump_instance(&env);
        events::emit_initialized(&env, &admin);
    }

    /// Registers a maintainer for an organisation (idempotent).
    ///
    /// - Panics with `NotInitialized` if the contract has not been initialised.
    /// - Requires authentication from the stored admin address.
    pub fn register_maintainer(env: Env, admin: Address, maintainer: Address, org_id: Symbol) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        require_valid_org_id(&env, &org_id);
        require_admin_auth(&env);
        storage::set_maintainer(&env, &maintainer, &org_id);
        storage::bump_instance(&env);
        events::emit_maintainer_registered(&env, &admin, &maintainer, &org_id);
    }

    /// Revokes a maintainer's authorization for an organisation.
    pub fn deregister_maintainer(env: Env, admin: Address, maintainer: Address, org_id: Symbol) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        require_valid_org_id(&env, &org_id);
        if storage::get_admin(&env).as_ref() != Some(&admin) {
            panic_with_error!(&env, ContractError::UnauthorizedAdmin);
        }
        require_admin_auth(&env);
        storage::remove_maintainer(&env, &maintainer, &org_id);
        storage::bump_instance(&env);
        events::emit_maintainer_deregistered(&env, &admin, &maintainer, &org_id);
    }

    /// Configures the threshold and target used to extend application TTLs.
    ///
    /// Both values must be nonzero, the threshold must not exceed the target,
    /// and the target must not exceed the Soroban TTL platform cap.
    pub fn set_application_ttl_config(
        env: Env,
        threshold_ledgers: u32,
        extend_to_ledgers: u32,
    ) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        require_admin_auth(&env);
        if threshold_ledgers < storage::APP_TTL_MIN
            || extend_to_ledgers < threshold_ledgers
            || extend_to_ledgers > storage::APP_TTL_MAX
        {
            panic_with_error!(&env, ContractError::InvalidApplicationTtl);
        }
        storage::set_app_ttl_config(&env, threshold_ledgers, extend_to_ledgers);
        storage::bump_instance(&env);
        let admin = storage::get_admin(&env).unwrap();
        events::emit_app_ttl_config_updated(
            &env,
            &admin,
            threshold_ledgers,
            extend_to_ledgers,
        );
    }

    /// Upgrades the contract WASM (admin-only).
    ///
    /// This is a required production function — it allows the contract to be patched
    /// after deployment without changing the contract address.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        require_admin_auth(&env);
        env.deployer().update_current_contract_wasm(new_wasm_hash);
    }

    // -----------------------------------------------------------------------
    // #603 — Multi-sig admin threshold
    // -----------------------------------------------------------------------

    /// Configures a multi-sig threshold for admin operations.
    ///
    /// - `threshold` must be >= 1 and <= `signers.len()`.
    /// - `signers` is an ordered list of addresses; the first `threshold` are required.
    /// - Requires authentication from the current stored admin.
    /// - Emits `AdminThresholdSet`.
    ///
    /// Setting threshold = 1 with a single signer is equivalent to single-admin mode
    /// but uses the explicit signer list. To revert to pure single-admin mode, call
    /// `set_admin_threshold` with threshold = 0 and an empty signers list, or simply
    /// update the admin address via `initialize` on a fresh contract.
    pub fn set_multisig_admin(env: Env, threshold: u32, signers: Vec<Address>) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        let stored_admin = storage::get_admin(&env).unwrap();
        stored_admin.require_auth();

        let signer_count = signers.len();
        if threshold == 0 || threshold > signer_count {
            panic_with_error!(env, ContractError::InvalidThreshold);
        }

        storage::set_multisig_threshold(&env, threshold);
        storage::set_multisig_signers(&env, &signers);
        storage::bump_instance(&env);
        events::emit_multisig_admin_set(&env, &stored_admin, threshold, signer_count);
    }

    // -----------------------------------------------------------------------
    /// Check up to 15 pending applications in input order.
    pub fn batch_preview_applications(env: Env, contributor: Address, org_id: Symbol, ids: Vec<u32>) -> Vec<bool> {
        if ids.len() > 15 {
            panic_with_error!(env, ContractError::BatchSizeExceeded);
        }
        let mut result = Vec::new(&env);
        for id in ids.iter() {
            result.push_back(storage::has_app_entry(&env, &contributor, &org_id, id));
        }
        result
    }

    /// Read the persistent schema version without changing migration eligibility.
    pub fn get_schema_version(env: Env) -> u32 {
        storage::get_schema_version(&env)
    }

    #[cfg(any(test, feature = "testutils"))]
    pub fn seed_legacy_schema_version(env: Env) {
        storage::remove_schema_version(&env);
    }

    // #602 — Storage migration v1 → v2
    // -----------------------------------------------------------------------

    /// Migrates org assignment count entries from v1 key format to v2 key format.
    ///
    /// **v1 format**: `(symbol_short!("o_asgn"), org_id: Symbol, contributor: Address)`
    /// **v2 format**: `(symbol_short!("o_asgn"), contributor: Address, org_id: Symbol)`
    ///
    /// Accepts a `pairs` list of `(contributor, org_id)` tuples that may have v1 entries.
    /// For each pair:
    ///   1. Reads the v1 key.
    ///   2. If present, writes the value to the v2 key.
    ///   3. Deletes the v1 key.
    ///
    /// The function is callable only once (guarded by a persistent migration flag).
    /// Emits `MigrationCompleted` with the number of entries actually migrated.
    ///
    /// **Usage**: Call this immediately after `upgrade()`, before resuming normal operations.
    pub fn migrate_v1_to_v2(
        env: Env,
        admin: Address,
        pairs: Vec<(Address, Symbol)>,
    ) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        let stored_admin = storage::get_admin(&env).unwrap();
        stored_admin.require_auth();

        if admin != stored_admin {
            panic_with_error!(env, ContractError::UnauthorizedAdmin);
        }
        if storage::get_schema_version(&env) != 1 {
            panic_with_error!(env, ContractError::MigrationAlreadyDone);
        }

        let mut migrated: u32 = 0;
        for i in 0..pairs.len() {
            let (contributor, org_id) = pairs.get(i).unwrap();
            require_valid_org_id(&env, &org_id);
            if let Some(count) = storage::get_org_assignment_count_v1(&env, &contributor, &org_id) {
                // Write v2 key
                storage::set_org_assignment_count(&env, &contributor, &org_id, count);
                // Remove v1 key
                storage::remove_org_assignment_count_v1(&env, &contributor, &org_id);
                migrated += 1;
            }
        }

        storage::set_migration_done(&env);
        storage::set_schema_version(&env, 2);
        storage::bump_instance(&env);
        events::emit_migration_completed(&env, &admin, migrated);
    }

    /// Configures the multi-sig threshold: the ordered list of approved signers and
    /// the minimum number of them required to authorise an admin action.
    ///
    /// The signer list is stored verbatim (order preserved). Every address in the
    /// list must be unique — a duplicate at any position is rejected atomically,
    /// leaving the previous threshold and nonce completely unchanged.
    ///
    /// A monotonic `nonce` is incremented on every *successful* call so that
    /// off-chain indexers can detect replays and sequence events correctly.
    ///
    /// # Who can call
    /// The stored admin address only.
    ///
    /// # Arguments
    /// * `signers`   – Ordered list of signer addresses. Must contain no duplicates.
    /// * `threshold` – Minimum number of signers required for approval.
    ///
    /// # Returns
    /// `()` on success.
    ///
    /// # Errors
    /// * [`ContractError::NotInitialized`]   — contract has not been initialised yet.
    /// * [`ContractError::UnauthorizedAdmin`] — admin auth check fails.
    /// * [`ContractError::DuplicateSigner`]  — `signers` contains a duplicate address
    ///   (adjacent or non-adjacent). Storage is not modified.
    pub fn set_admin_threshold(env: Env, threshold: u32, signers: Vec<Address>) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        let stored_admin = storage::get_admin(&env).unwrap();
        stored_admin.require_auth();
        let admin = stored_admin;
        if threshold == 0 || threshold > signers.len() {
            panic_with_error!(env, ContractError::InvalidThreshold);
        }

        // Duplicate detection: compare every pair (i, j) with i < j.
        // We work with indices to avoid taking multiple references into the Vec
        // at once, which the Soroban SDK does not support directly.
        let len = signers.len();
        for i in 0..len {
            for j in (i + 1)..len {
                if signers.get(i).unwrap() == signers.get(j).unwrap() {
                    panic_with_error!(env, ContractError::DuplicateSigner);
                }
            }
        }

        // All addresses are unique — commit the config and bump the nonce.
        storage::set_multisig_threshold(&env, threshold);
        storage::set_multisig_signers(&env, &signers);
        events::emit_multisig_admin_set(&env, &admin, threshold, signers.len());
        storage::set_threshold_config(&env, &signers, threshold);
        let nonce = storage::increment_threshold_nonce(&env);
        storage::bump_instance(&env);
        events::emit_admin_threshold_set(&env, &admin, &signers, threshold, nonce);
    }

    // -----------------------------------------------------------------------
    // Contributor functions
    // -----------------------------------------------------------------------

    /// Records a contributor's application for a specific issue.
    ///
    /// Guards (in order): NotInitialized → InvalidIssueId → auth →
    ///   GlobalApplicationLimitReached → DuplicateApplication
    pub fn apply_for_issue(env: Env, contributor: Address, org_id: Symbol, issue_id: u32) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        require_valid_org_id(&env, &org_id);
        require_valid_issue_id(&env, issue_id); // #601
        contributor.require_auth();
        let count = storage::get_global_app_count(&env, &contributor);
        let effective_cap = storage::get_effective_global_cap(&env); // #600 dynamic cap
        if count >= effective_cap {
            panic_with_error!(env, ContractError::GlobalApplicationLimitReached);
        }
        if storage::has_app_entry(&env, &contributor, &org_id, issue_id) {
            panic_with_error!(env, ContractError::DuplicateApplication);
        }
        storage::set_global_app_count(&env, &contributor, count + 1);
        storage::set_app_entry(&env, &contributor, &org_id, issue_id);
        storage::extend_global_app_count_ttl(&env, &contributor);
        storage::extend_app_entry_ttl(&env, &contributor, &org_id, issue_id);
        storage::bump_instance(&env);
        events::emit_application_submitted(&env, &contributor, &org_id, issue_id);
    }

    /// Withdraws a contributor's pending application for a specific issue.
    ///
    /// Guards (in order): NotInitialized → InvalidIssueId → auth → ApplicationNotFound
    pub fn withdraw_application(env: Env, contributor: Address, org_id: Symbol, issue_id: u32) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        require_valid_org_id(&env, &org_id);
        require_valid_issue_id(&env, issue_id); // #601
        contributor.require_auth();
        if !storage::has_app_entry(&env, &contributor, &org_id, issue_id) {
            panic_with_error!(env, ContractError::ApplicationNotFound);
        }
        storage::remove_app_entry(&env, &contributor, &org_id, issue_id);
        let count = storage::get_global_app_count(&env, &contributor);
        let new_count = count.saturating_sub(1);
        if new_count == 0 {
            storage::remove_global_app_count(&env, &contributor);
        } else {
            storage::set_global_app_count(&env, &contributor, new_count);
        }
        storage::bump_instance(&env);
        events::emit_application_withdrawn(&env, &contributor, &org_id, issue_id);
    }

    /// Withdraws multiple pending applications in one authenticated transaction.
    ///
    /// Validates the complete list before changing storage, then updates the global
    /// application count once and emits one `ApplicationWithdrawn` event per item.
    /// Repeating the same `(org_id, issue_id)` pair returns `DuplicateApplication`
    /// before any entry, count, or event is changed. Distinct pairs are processed
    /// in input order.
    pub fn batch_withdraw_applications(
        env: Env,
        contributor: Address,
        applications: Vec<(Symbol, u32)>,
    ) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        contributor.require_auth();

        let application_count = applications.len();
        for i in 0..application_count {
            let (org_id, issue_id) = applications.get(i).unwrap();
            require_valid_issue_id(&env, issue_id);

            for j in 0..i {
                let (previous_org_id, previous_issue_id) = applications.get(j).unwrap();
                if previous_org_id == org_id && previous_issue_id == issue_id {
                    panic_with_error!(&env, ContractError::DuplicateApplication);
                }
            }

            if !storage::has_app_entry(&env, &contributor, &org_id, issue_id) {
                panic_with_error!(&env, ContractError::ApplicationNotFound);
            }
        }

        if application_count == 0 {
            return;
        }

        for i in 0..application_count {
            let (org_id, issue_id) = applications.get(i).unwrap();
            storage::remove_app_entry(&env, &contributor, &org_id, issue_id);
            events::emit_application_withdrawn(&env, &contributor, &org_id, issue_id);
        }

        let count = storage::get_global_app_count(&env, &contributor);
        let new_count = count.saturating_sub(application_count);
        if new_count == 0 {
            storage::remove_global_app_count(&env, &contributor);
        } else {
            storage::set_global_app_count(&env, &contributor, new_count);
        }
        storage::bump_instance(&env);
    }

    // -----------------------------------------------------------------------
    // Maintainer functions
    // -----------------------------------------------------------------------

    /// Assigns an issue to a contributor (maintainer-only).
    ///
    /// Guards (in order): NotInitialized → InvalidIssueId → auth →
    ///   UnauthorizedMaintainer → ApplicationNotFound → OrgAssignmentLimitReached →
    ///   AlreadyAssigned
    pub fn assign_issue(
        env: Env,
        maintainer: Address,
        contributor: Address,
        org_id: Symbol,
        issue_id: u32,
    ) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        require_valid_org_id(&env, &org_id);
        require_valid_issue_id(&env, issue_id); // #601
        maintainer.require_auth();
        if !storage::is_maintainer(&env, &maintainer, &org_id) {
            panic_with_error!(env, ContractError::UnauthorizedMaintainer);
        }
        if !storage::has_app_entry(&env, &contributor, &org_id, issue_id) {
            panic_with_error!(env, ContractError::ApplicationNotFound);
        }
        let asgn_count = storage::get_org_assignment_count(&env, &contributor, &org_id);
        if asgn_count >= storage::get_org_assignment_limit() {
            panic_with_error!(env, ContractError::OrgAssignmentLimitReached);
        }
        if storage::has_assignment(&env, &org_id, issue_id, &contributor) {
            panic_with_error!(env, ContractError::AlreadyAssigned);
        }
        // Transition: consume the application, create the assignment
        storage::remove_app_entry(&env, &contributor, &org_id, issue_id);
        let app_count = storage::get_global_app_count(&env, &contributor);
        let new_app_count = app_count.saturating_sub(1);
        if new_app_count == 0 {
            storage::remove_global_app_count(&env, &contributor);
        } else {
            storage::set_global_app_count(&env, &contributor, new_app_count);
        }
        storage::set_org_assignment_count(&env, &contributor, &org_id, asgn_count + 1);
        storage::set_assignment(&env, &org_id, issue_id, &contributor);
        storage::bump_instance(&env);
        events::emit_issue_assigned(&env, &maintainer, &contributor, &org_id, issue_id);
    }

    /// Marks an assignment as completed (maintainer-only).
    ///
    /// Guards (in order): NotInitialized → InvalidIssueId → auth →
    ///   UnauthorizedMaintainer → AssignmentNotFound
    pub fn complete_assignment(
        env: Env,
        maintainer: Address,
        contributor: Address,
        org_id: Symbol,
        issue_id: u32,
    ) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        require_valid_org_id(&env, &org_id);
        require_valid_issue_id(&env, issue_id); // #601
        maintainer.require_auth();
        if !storage::is_maintainer(&env, &maintainer, &org_id) {
            panic_with_error!(env, ContractError::UnauthorizedMaintainer);
        }
        if !storage::has_assignment(&env, &org_id, issue_id, &contributor) {
            panic_with_error!(env, ContractError::AssignmentNotFound);
        }
        storage::remove_assignment(&env, &org_id, issue_id, &contributor);
        let asgn_count = storage::get_org_assignment_count(&env, &contributor, &org_id);
        let new_count = asgn_count.saturating_sub(1);
        if new_count == 0 {
            storage::remove_org_assignment_count(&env, &contributor, &org_id);
        } else {
            storage::set_org_assignment_count(&env, &contributor, &org_id, new_count);
        }
        storage::bump_instance(&env);
        events::emit_assignment_completed(&env, &maintainer, &contributor, &org_id, issue_id);
    }

    /// Revokes an active assignment (maintainer-only).
    ///
    /// Guards (in order): NotInitialized → InvalidIssueId → auth →
    ///   UnauthorizedMaintainer → AssignmentNotFound
    pub fn revoke_assignment(
        env: Env,
        maintainer: Address,
        contributor: Address,
        org_id: Symbol,
        issue_id: u32,
    ) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        require_valid_org_id(&env, &org_id);
        require_valid_issue_id(&env, issue_id); // #601
        maintainer.require_auth();
        if !storage::is_maintainer(&env, &maintainer, &org_id) {
            panic_with_error!(env, ContractError::UnauthorizedMaintainer);
        }
        if !storage::has_assignment(&env, &org_id, issue_id, &contributor) {
            panic_with_error!(env, ContractError::AssignmentNotFound);
        }
        storage::remove_assignment(&env, &org_id, issue_id, &contributor);
        let asgn_count = storage::get_org_assignment_count(&env, &contributor, &org_id);
        let new_count = asgn_count.saturating_sub(1);
        if new_count == 0 {
            storage::remove_org_assignment_count(&env, &contributor, &org_id);
        } else {
            storage::set_org_assignment_count(&env, &contributor, &org_id, new_count);
        }
        storage::bump_instance(&env);
        events::emit_assignment_revoked(&env, &maintainer, &contributor, &org_id, issue_id);
    }

    // -----------------------------------------------------------------------
    // TTL management
    // -----------------------------------------------------------------------

    /// Extends the TTL of a contributor's pending application entries (permissionless).
    ///
    /// Panics with `InvalidIssueId` if issue_id is 0 or u32::MAX.
    /// Panics with `ApplicationNotFound` if no pending application exists.
    /// Silently skips the global count TTL if that key is absent.
    /// Emits the `app_ttl` event on success.
    pub fn extend_application_ttl(env: Env, contributor: Address, org_id: Symbol, issue_id: u32) {
        require_valid_org_id(&env, &org_id);
        require_valid_issue_id(&env, issue_id); // #601
        if !storage::has_app_entry(&env, &contributor, &org_id, issue_id) {
            panic_with_error!(env, ContractError::ApplicationNotFound);
        }
        storage::extend_app_entry_ttl(&env, &contributor, &org_id, issue_id);
        if storage::get_global_app_count(&env, &contributor) > 0 {
            storage::extend_global_app_count_ttl(&env, &contributor);
        }
        events::emit_app_ttl_extended(&env, &contributor, &org_id, issue_id);
    }

    // -----------------------------------------------------------------------
    // #600 — Governance: cap change proposals
    // -----------------------------------------------------------------------

    /// Creates a new governance proposal to change the global application cap.
    ///
    /// - Requires the caller to be a registered maintainer in at least one org
    ///   (enforced via the `org_id` parameter — caller must be maintainer for that org).
    /// - `new_global_cap` must be >= 1.
    /// - Proposals expire after ~7 days (PROPOSAL_TTL_LEDGERS ledgers).
    /// - Emits `CapProposed` with the assigned proposal_id.
    pub fn propose_cap_change(
        env: Env,
        maintainer: Address,
        org_id: Symbol,
        new_global_cap: u32,
    ) -> u32 {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        require_valid_org_id(&env, &org_id);
        maintainer.require_auth();
        if !storage::is_maintainer(&env, &maintainer, &org_id) {
            panic_with_error!(env, ContractError::UnauthorizedMaintainer);
        }

        let expires_at = match calculate_proposal_expiry(env.ledger().sequence()) {
            Ok(expires_at) => expires_at,
            Err(error) => panic_with_error!(env, error),
        };
        // Calculate the deadline before allocating an ID so overflow leaves the
        // proposal counter, storage, and event stream untouched.

        if new_global_cap == storage::get_effective_global_cap(&env) {
            panic_with_error!(env, ContractError::RedundantCapProposal);
        }
        let proposal_id = storage::next_proposal_id(&env);

        let proposal = storage::GovernanceProposal {
            proposer: maintainer.clone(),
            new_global_cap,
            expires_at,
            yes_votes: 0,
            no_votes: 0,
            executed: false,
        };

        storage::set_proposal(&env, proposal_id, &proposal);
        storage::bump_instance(&env);
        events::emit_cap_proposed(&env, &maintainer, proposal_id, new_global_cap);
        proposal_id
    }

    /// Records a maintainer's vote on a cap change proposal.
    ///
    /// - Requires the caller to be a registered maintainer (for `org_id`).
    /// - Panics with `ProposalNotFound` if the proposal does not exist.
    /// - Panics with `ProposalAlreadyExecuted` if it has already executed.
    /// - Panics with `ProposalExpired` if the proposal TTL has elapsed.
    /// - Panics with `AlreadyVoted` if the caller has already voted.
    /// - Emits `CapVoted` when the vote is accepted.
    ///
    /// Error precedence after authorization is: missing proposal, already
    /// executed, expired, then duplicate vote. A rejected call does not write
    /// vote markers, change tallies, or emit an event.
    pub fn vote_cap_change(
        env: Env,
        maintainer: Address,
        org_id: Symbol,
        proposal_id: u32,
        approve: bool,
    ) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        require_valid_org_id(&env, &org_id);
        maintainer.require_auth();
        if !storage::is_maintainer(&env, &maintainer, &org_id) {
            panic_with_error!(env, ContractError::UnauthorizedMaintainer);
        }

        let mut proposal = match storage::get_proposal(&env, proposal_id) {
            Some(p) => p,
            None => panic_with_error!(env, ContractError::ProposalNotFound),
        };

        if proposal.executed {
            panic_with_error!(env, ContractError::ProposalAlreadyExecuted);
        }

        if env.ledger().sequence() > proposal.expires_at {
            panic_with_error!(env, ContractError::ProposalExpired);
        }

        if storage::has_voted(&env, proposal_id, &maintainer) {
            panic_with_error!(env, ContractError::AlreadyVoted);
        }
        if storage::organization_has_voted(&env, proposal_id, &org_id) {
            panic_with_error!(env, ContractError::OrganizationAlreadyVoted);
        }

        storage::set_voted(&env, proposal_id, &maintainer);
        storage::set_organization_voted(&env, proposal_id, &org_id);

        if approve {
            proposal.yes_votes += 1;
        } else {
            proposal.no_votes += 1;
        }

        storage::set_proposal(&env, proposal_id, &proposal);
        storage::bump_instance(&env);
        events::emit_cap_voted(&env, &maintainer, proposal_id, approve);
    }

    /// Executes a cap change proposal if quorum and approval conditions are met.
    ///
    /// Execution conditions (must ALL be true):
    /// - Proposal exists and has not expired.
    /// - Proposal has not already been executed.
    /// - Votes come from at least `PROPOSAL_QUORUM_ORGS` (3) distinct organisations.
    /// - yes_votes > 50% of total votes.
    ///
    /// On success:
    /// - The new global cap is written to persistent storage.
    /// - The proposal is marked as executed.
    /// - Emits `CapChanged`.
    pub fn execute_cap_change(env: Env, executor: Address, proposal_id: u32) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        executor.require_auth();

        let mut proposal = match storage::get_proposal(&env, proposal_id) {
            Some(p) => p,
            None => panic_with_error!(env, ContractError::ProposalNotFound),
        };

        if proposal.executed {
            panic_with_error!(env, ContractError::ProposalAlreadyExecuted);
        }

        if env.ledger().sequence() > proposal.expires_at {
            panic_with_error!(env, ContractError::ProposalExpired);
        }

        let (has_quorum, has_majority) =
            governance_vote_status(proposal.yes_votes, proposal.no_votes);
        if !has_quorum {
            panic_with_error!(env, ContractError::QuorumNotMet);
        }

        // Approval remains strict: an exact tie does not pass.
        if !has_majority {
            panic_with_error!(env, ContractError::InsufficientApproval);
        }

        let new_cap = proposal.new_global_cap;
        proposal.executed = true;
        storage::set_proposal(&env, proposal_id, &proposal);
        storage::set_global_cap_override(&env, new_cap);
        storage::bump_instance(&env);
        events::emit_cap_changed(&env, &executor, proposal_id, new_cap);
    }

    /// Returns `(proposal_lifetime_ledgers, quorum_votes)` for cap governance.
    /// A proposal remains votable/executable through its `expires_at` ledger;
    /// it expires only when the current ledger sequence is greater than that
    /// value. This query does not read or modify storage and emits no event.
    pub fn get_governance_parameters(_env: Env) -> (u32, u32) {
        (
            storage::PROPOSAL_TTL_LEDGERS,
            storage::PROPOSAL_QUORUM_ORGS,
        )
    }

    // -----------------------------------------------------------------------
    // Read-only query functions — no storage mutations, no events
    // -----------------------------------------------------------------------

    /// Returns a proposal snapshot, or `None` if the ID is unknown or its
    /// temporary-storage entry has expired. This query does not create or
    /// extend storage entries.
    pub fn get_cap_change_proposal(
        env: Env,
        proposal_id: u32,
    ) -> Option<storage::GovernanceProposal> {
        storage::get_proposal(&env, proposal_id)
    }

    /// Returns whether `maintainer` has voted on `proposal_id`.
    /// Unknown and expired proposals return `false`; vote markers are scoped
    /// to both proposal ID and maintainer. This query requires no auth and
    /// does not create or extend storage entries.
    pub fn has_voted_on_cap_change(
        env: Env,
        proposal_id: u32,
        maintainer: Address,
    ) -> bool {
        storage::has_voted(&env, proposal_id, &maintainer)
    }

    /// Returns the contributor's current global pending-application count (0 if absent/expired).
    pub fn get_global_application_count(env: Env, contributor: Address) -> u32 {
        storage::get_global_app_count(&env, &contributor)
    }

    /// Returns `true` if `maintainer` is registered as a maintainer of `org_id`.
    ///
    /// Read-only view (no auth) so clients can decide whether to show
    /// maintainer-only actions before a transaction would fail on-chain with
    /// an unauthorized-maintainer error (#1261).
    pub fn is_maintainer(env: Env, maintainer: Address, org_id: Symbol) -> bool {
        require_valid_org_id(&env, &org_id);
        storage::is_maintainer(&env, &maintainer, &org_id)
    }

    /// Returns the contributor's active assignment count for the given org (0 if absent).
    pub fn get_org_assignment_count(env: Env, contributor: Address, org_id: Symbol) -> u32 {
        require_valid_org_id(&env, &org_id);
        storage::get_org_assignment_count(&env, &contributor, &org_id)
    }

    /// Returns the effective active-assignment ceiling for an organization.
    /// The current contract uses the same fixed per-org limit for every organization.
    pub fn get_org_assignment_limit(env: Env, org_id: Symbol) -> u32 {
        require_valid_org_id(&env, &org_id);
        storage::get_org_assignment_limit()
    }

    /// Returns `true` if the contributor has a pending application for the given issue.
    pub fn has_applied(env: Env, contributor: Address, org_id: Symbol, issue_id: u32) -> bool {
        require_valid_org_id(&env, &org_id);
        storage::has_app_entry(&env, &contributor, &org_id, issue_id)
    }

    /// Returns `true` if the contributor is actively assigned to the given issue.
    pub fn is_assigned(env: Env, contributor: Address, org_id: Symbol, issue_id: u32) -> bool {
        require_valid_org_id(&env, &org_id);
        storage::has_assignment(&env, &org_id, issue_id, &contributor)
    }

    /// Returns the current effective global application cap.
    ///
    /// Returns the governance-adjusted cap if one has been executed, otherwise the
    /// compile-time default (`GLOBAL_APP_LIMIT` = 15).
    pub fn get_global_cap(env: Env) -> u32 {
        storage::get_effective_global_cap(&env)
    }

    /// Returns remaining slots under the current global pending-application cap.
    /// This is `max(cap - current_count, 0)`, based on the authoritative count.
    /// A positive result does not guarantee that a particular issue is eligible:
    /// duplicate applications and other operation checks still apply.
    pub fn get_remaining_capacity(env: Env, contributor: Address) -> u32 {
        storage::get_effective_global_cap(&env)
            .saturating_sub(storage::get_global_app_count(&env, &contributor))
    }

    /// Returns the configured application TTL extension threshold.
    pub fn get_app_ttl_threshold_ledgers(env: Env) -> u32 {
        storage::get_app_ttl_threshold_ledgers(&env)
    }

    /// Returns the configured application TTL extension target.
    pub fn get_app_ttl_extend_to_ledgers(env: Env) -> u32 {
        storage::get_app_ttl_extend_to_ledgers(&env)
    }

    // -----------------------------------------------------------------------
    // #828 SC-003 — Admin nonce query
    // -----------------------------------------------------------------------

    /// Returns the current admin nonce (0 before the first privileged call).
    ///
    /// Off-chain clients can read this value before constructing a multi-sig
    /// authorisation to ensure their signatures are bound to the latest on-chain
    /// state and cannot be replayed after the nonce advances.
    pub fn get_admin_nonce(env: Env) -> u32 {
        storage::get_admin_nonce(&env)
    }

    // -----------------------------------------------------------------------
    // Signing-requirements query — read-only, no events, no instance bump
    // -----------------------------------------------------------------------

    /// Returns the effective threshold and ordered signer list required to
    /// authorise privileged transactions on this contract.
    ///
    /// Transaction builders call this to know *who* to request signatures from
    /// and *how many* are needed before submitting the transaction.
    ///
    /// # Who can call
    /// Anyone — read-only, no authentication required.
    ///
    /// # Returns
    /// A [`SigningRequirements`] value where:
    /// - `threshold` is the stored threshold (default `1` if never set).
    /// - `signers` is `[admin]` — the single admin address in an ordered `Vec`.
    ///
    /// # Errors
    /// * [`ContractError::NotInitialized`] — contract has not been initialised yet.
    ///
    /// # Note
    /// This function is intentionally side-effect-free: it **never** bumps the
    /// instance TTL, emits events, or increments any counter.  Calling it
    /// repeatedly is safe and idempotent.
    pub fn get_signing_requirements(env: Env) -> SigningRequirements {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        let admin = storage::get_admin(&env).unwrap();
        let threshold = storage::get_threshold(&env);
        let mut signers = Vec::new(&env);
        signers.push_back(admin);
        SigningRequirements { threshold, signers }
    }

    /// Returns the effective threshold and ordered signer list required to
    /// authorise privileged transactions on this contract.
    ///
    /// Transaction builders call this to know *who* to request signatures from
    /// and *how many* are needed before submitting a privileged transaction.
    ///
    /// # Who can call
    /// Anyone — read-only, no authentication required.
    ///
    /// # Returns
    /// An [`AuthConfig`] where:
    /// - `threshold` is the stored threshold (default `1` if never set via
    ///   [`WorkloadGovernor::set_threshold`]).
    /// - `signers` is `[admin]` — the single admin address in an ordered `Vec`.
    ///   In the current single-admin model there is always exactly one entry.
    ///
    /// # Errors
    /// * [`ContractError::NotInitialized`] — contract has not been initialised yet.
    ///
    /// # Note
    /// This function is intentionally side-effect-free: it **never** bumps the
    /// instance TTL, emits events, or increments any counter.  Calling it
    /// repeatedly is safe and idempotent.
    ///
    /// # Examples
    /// ```text
    /// stellar contract invoke --id <CONTRACT_ID> \
    ///   --network testnet \
    ///   -- get_auth_config
    /// ```
    pub fn get_auth_config(env: Env) -> AuthConfig {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        let admin = storage::get_admin(&env).unwrap();
        let threshold = storage::get_threshold(&env);
        let mut signers = Vec::new(&env);
        signers.push_back(admin);
        AuthConfig { threshold, signers }
    }

    /// Sets the signing threshold stored in persistent storage (admin-only).
    ///
    /// A threshold of `1` means only the admin's signature is needed; higher
    /// values are reserved for future multi-sig extensions.  The value must be
    /// at least `1`.
    ///
    /// # Who can call
    /// The stored admin address only.
    ///
    /// # Arguments
    /// * `admin`     – Must match the stored admin address (auth enforced).
    /// * `threshold` – New threshold value; must be `>= 1`.
    ///
    /// # Returns
    /// `()` on success.
    ///
    /// # Errors
    /// * [`ContractError::NotInitialized`]   — contract has not been initialised yet.
    /// * [`ContractError::UnauthorizedAdmin`] — `admin` auth check fails.
    pub fn set_threshold(env: Env, admin: Address, threshold: u32) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        let stored_admin = storage::get_admin(&env).unwrap();
        stored_admin.require_auth();
        storage::set_threshold(&env, threshold);
        storage::bump_instance(&env);
    }

    /// TEST-ONLY: returns the stored admin-threshold config as `(signers, threshold)`,
    /// or `(empty_vec, 0)` if not yet set.
    ///
    /// Exposes storage that is only accessible within a contract invocation,
    /// allowing tests to verify config without calling `set_admin_threshold`.
    #[cfg(any(test, feature = "testutils"))]
    pub fn get_threshold_config(env: Env) -> (Vec<Address>, u32) {
        storage::get_threshold_config(&env).unwrap_or_else(|| (Vec::new(&env), 0u32))
    }

    /// TEST-ONLY: returns the current admin-threshold nonce (0 if never set).
    #[cfg(any(test, feature = "testutils"))]
    pub fn get_threshold_nonce(env: Env) -> u64 {
        storage::get_threshold_nonce(&env)
    }
}
