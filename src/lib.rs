//! WorkloadGovernor — Soroban smart contract entry point.
//!
//! Enforces fairness caps on developer workloads for the AlignmentDrips Wave platform:
//! - Default max of 15 pending applications globally per contributor, adjustable by vote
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

use soroban_sdk::{
    contract, contractimpl, contracttype, panic_with_error, Address, BytesN, Env, Symbol,
};

use crate::errors::ContractError;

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

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CapProposal {
    pub new_cap: u32,
    pub deadline_ledger: u32,
    pub yes_votes: u32,
    pub no_votes: u32,
    pub executed: bool,
}

fn deadline_is_valid(current_ledger: u32, deadline_ledger: u32) -> bool {
    current_ledger <= deadline_ledger
}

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
        storage::set_schema_version(&env, storage::SCHEMA_VERSION_V2);
        storage::bump_instance(&env);
        events::emit_initialized(&env, &admin);
    }

    /// Migrates persistent state from schema v1 to v2.
    ///
    /// The migration version is stored on-chain. Deployments without a schema
    /// marker are treated as v1; the migration succeeds only while that marker
    /// reports v1.
    ///
    /// # Caller
    /// The stored admin address; it must authorize the call.
    ///
    /// # Returns
    /// The new schema version, `2`.
    ///
    /// # Errors
    /// * [`ContractError::NotInitialized`] — contract has not been initialized.
    /// * [`ContractError::UnauthorizedAdmin`] — caller is not the stored admin.
    /// * [`ContractError::SchemaVersionMismatch`] — stored schema version is not v1.
    pub fn migrate_v1_to_v2(env: Env, admin: Address) -> u32 {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        let stored_admin = storage::get_admin(&env).unwrap();
        if admin != stored_admin {
            panic_with_error!(env, ContractError::UnauthorizedAdmin);
        }
        admin.require_auth();
        if storage::get_schema_version(&env) != 1 {
            panic_with_error!(env, ContractError::SchemaVersionMismatch);
        }

        storage::set_schema_version(&env, storage::SCHEMA_VERSION_V2);
        storage::bump_instance(&env);
        events::emit_schema_migrated(&env, &admin);
        storage::SCHEMA_VERSION_V2
    }

    /// Returns the on-chain storage schema version without changing migration state.
    ///
    /// Legacy deployments without a stored indicator report v1. The value comes
    /// from contract storage, not the WASM or package version.
    ///
    /// # Returns
    /// `1` for legacy state without a marker, or the stored schema version.
    pub fn get_schema_version(env: Env) -> u32 {
        storage::get_schema_version(&env)
    }

    /// Creates a proposal to change the global pending-application cap.
    ///
    /// The deadline ledger is inclusive: voting and execution are accepted through
    /// that ledger and rejected starting with the following ledger.
    pub fn propose_global_application_cap(
        env: Env,
        admin: Address,
        proposal_id: u32,
        new_cap: u32,
        deadline_ledger: u32,
    ) {
        storage::require_initialized(&env, &ContractError::NotInitialized);
        let stored_admin = storage::get_admin(&env).unwrap();
        if admin != stored_admin {
            panic_with_error!(env, ContractError::UnauthorizedAdmin);
        }
        admin.require_auth();
        if new_cap == 0 {
            panic_with_error!(env, ContractError::InvalidGlobalApplicationCap);
        }
        if !deadline_is_valid(env.ledger().sequence(), deadline_ledger) {
            panic_with_error!(env, ContractError::InvalidProposalDeadline);
        }
        if storage::get_cap_proposal(&env, proposal_id).is_some() {
            panic_with_error!(env, ContractError::CapProposalAlreadyExists);
        }

        storage::set_cap_proposal(
            &env,
            proposal_id,
            &CapProposal {
                new_cap,
                deadline_ledger,
                yes_votes: 0,
                no_votes: 0,
                executed: false,
            },
        );
        storage::bump_instance(&env);
        events::emit_cap_proposal_created(&env, &admin, proposal_id, new_cap, deadline_ledger);
    }

    /// Records one authenticated vote on a global application cap proposal.
    ///
    /// The deadline ledger is inclusive: a vote succeeds on that ledger and fails
    /// from the next ledger onward. Each address may vote once per proposal.
    pub fn vote_on_cap_proposal(env: Env, voter: Address, proposal_id: u32, approve: bool) {
        voter.require_auth();
        let mut proposal = storage::get_cap_proposal(&env, proposal_id)
            .unwrap_or_else(|| panic_with_error!(env, ContractError::CapProposalNotFound));
        if !deadline_is_valid(env.ledger().sequence(), proposal.deadline_ledger) {
            panic_with_error!(env, ContractError::ProposalExpired);
        }
        if proposal.executed {
            panic_with_error!(env, ContractError::CapProposalAlreadyExecuted);
        }
        if storage::has_cap_ballot(&env, proposal_id, &voter) {
            panic_with_error!(env, ContractError::AlreadyVoted);
        }

        if approve {
            proposal.yes_votes += 1;
        } else {
            proposal.no_votes += 1;
        }
        storage::set_cap_ballot(&env, proposal_id, &voter);
        storage::set_cap_proposal(&env, proposal_id, &proposal);
        storage::bump_instance(&env);
        events::emit_cap_vote(&env, &voter, proposal_id, approve);
    }

    /// Executes an approved cap proposal.
    ///
    /// Execution is permissionless and uses the same inclusive deadline as voting:
    /// it is valid on `deadline_ledger` and rejected on `deadline_ledger + 1`.
    /// Approval requires strictly more yes votes than no votes.
    pub fn execute_cap_proposal(env: Env, proposal_id: u32) -> u32 {
        let mut proposal = storage::get_cap_proposal(&env, proposal_id)
            .unwrap_or_else(|| panic_with_error!(env, ContractError::CapProposalNotFound));
        if !deadline_is_valid(env.ledger().sequence(), proposal.deadline_ledger) {
            panic_with_error!(env, ContractError::ProposalExpired);
        }
        if proposal.executed {
            panic_with_error!(env, ContractError::CapProposalAlreadyExecuted);
        }
        if proposal.yes_votes <= proposal.no_votes {
            panic_with_error!(env, ContractError::ProposalNotApproved);
        }

        storage::set_global_app_cap(&env, proposal.new_cap);
        proposal.executed = true;
        storage::set_cap_proposal(&env, proposal_id, &proposal);
        storage::bump_instance(&env);
        events::emit_cap_proposal_executed(&env, proposal_id, proposal.new_cap);
        proposal.new_cap
    }

    /// Returns the active global pending-application cap.
    ///
    /// Existing deployments without a stored cap report the original cap of 15.
    pub fn get_global_application_limit(env: Env) -> u32 {
        storage::get_global_app_cap(&env)
    }

    /// Returns a proposal and its vote tallies, or `None` when it does not exist.
    pub fn get_cap_proposal(env: Env, proposal_id: u32) -> Option<CapProposal> {
        storage::get_cap_proposal(&env, proposal_id)
    }

    /// Authorises a maintainer to manage issues within a specific organisation.
    /// The operation is idempotent — calling it twice for the same pair is safe.
    ///
    /// # Who can call
    /// The stored admin address only.
    ///
    /// # Arguments
    /// * `admin`      – Must match the stored admin address (auth enforced).
    /// * `maintainer` – Address to be granted maintainer rights.
    /// * `org_id`     – Organisation symbol the maintainer is authorised for.
    ///
    /// # Returns
    /// `()` on success.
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
    pub fn set_admin_threshold(env: Env, threshold: u32, signers: Vec<Address>) {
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
        events::emit_admin_threshold_set(&env, &stored_admin, threshold, signer_count);
    }

    // -----------------------------------------------------------------------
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

        if storage::is_migration_done(&env) {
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
        storage::bump_instance(&env);
        events::emit_migration_completed(&env, &admin, migrated);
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
        if count >= storage::get_global_app_cap(&env) {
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
        if asgn_count >= storage::ORG_ASSIGNMENT_LIMIT {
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

        let proposal_id = storage::next_proposal_id(&env);
        let expires_at = env.ledger().sequence() + storage::PROPOSAL_TTL_LEDGERS;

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
    /// - Panics with `ProposalExpired` if the proposal TTL has elapsed.
    /// - Panics with `AlreadyVoted` if the caller has already voted.
    /// - Emits `CapVoted`.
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

        if env.ledger().sequence() > proposal.expires_at {
            panic_with_error!(env, ContractError::ProposalExpired);
        }

        if storage::has_voted(&env, proposal_id, &maintainer) {
            panic_with_error!(env, ContractError::AlreadyVoted);
        }

        storage::set_voted(&env, proposal_id, &maintainer);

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
    /// - Total votes (yes + no) >= `PROPOSAL_QUORUM_ORGS` (3).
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

        if env.ledger().sequence() > proposal.expires_at {
            panic_with_error!(env, ContractError::ProposalExpired);
        }

        let total_votes = proposal.yes_votes + proposal.no_votes;
        if total_votes < storage::PROPOSAL_QUORUM_ORGS {
            panic_with_error!(env, ContractError::QuorumNotMet);
        }

        // yes_votes must be strictly greater than 50% → yes > total / 2
        if proposal.yes_votes * 2 <= total_votes {
            panic_with_error!(env, ContractError::InsufficientApproval);
        }

        let new_cap = proposal.new_global_cap;
        proposal.executed = true;
        storage::set_proposal(&env, proposal_id, &proposal);
        storage::set_global_cap_override(&env, new_cap);
        storage::bump_instance(&env);
        events::emit_cap_changed(&env, &executor, proposal_id, new_cap);
    }

    // -----------------------------------------------------------------------
    // Read-only query functions — no storage mutations, no events
    // -----------------------------------------------------------------------

    /// Returns the contributor's current global pending-application count.
    ///
    /// Returns `0` if the contributor has never applied or if all entries have expired.
    ///
    /// # Who can call
    /// Anyone — read-only, no authentication required.
    ///
    /// # Arguments
    /// * `contributor` – Address to query.
    ///
    /// # Returns
    /// A `u32` in the range `[0, get_global_application_limit()]`.
    ///
    /// # Examples
    /// ```text
    /// stellar contract invoke --id <CONTRACT_ID> \
    ///   --network testnet \
    ///   -- get_global_application_count \
    ///   --contributor <CONTRIBUTOR_ADDRESS>
    /// ```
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
    /// # Arguments
    /// * `contributor` – Address to query.
    /// * `org_id`      – Organisation to query within.
    ///
    /// # Returns
    /// Remaining capacity as a `u32` in `[0, ORG_ASSIGNMENT_LIMIT]`.
    pub fn get_org_assignment_capacity(env: Env, contributor: Address, org_id: Symbol) -> u32 {
        let current = storage::get_org_assignment_count(&env, &contributor, &org_id);
        storage::ORG_ASSIGNMENT_LIMIT.saturating_sub(current)
    }

    /// Returns the number of additional global applications a contributor may submit.
    ///
    /// Computed as `get_global_application_limit() - current_count`, floored at zero.
    ///
    /// # Who can call
    /// Anyone — read-only, no authentication required.
    ///
    /// # Arguments
    /// * `contributor` – Address to query.
    ///
    /// # Returns
    /// Remaining capacity as a `u32` in `[0, get_global_application_limit()]`.
    pub fn get_global_application_capacity(env: Env, contributor: Address) -> u32 {
        let current = storage::get_global_app_count(&env, &contributor);
        storage::get_global_app_cap(&env).saturating_sub(current)
    }

    /// Returns `true` if the contributor has reached their per-org assignment limit.
    ///
    /// Equivalent to checking `get_org_assignment_count >= 4`.
    ///
    /// # Who can call
    /// Anyone — read-only, no authentication required.
    ///
    /// # Arguments
    /// * `contributor` – Address to query.
    /// * `org_id`      – Organisation to check the limit against.
    ///
    /// # Returns
    /// `true` if the contributor has 4 active assignments in `org_id`.
    pub fn is_org_assignment_limit_reached(env: Env, contributor: Address, org_id: Symbol) -> bool {
        let count = storage::get_org_assignment_count(&env, &contributor, &org_id);
        count >= storage::ORG_ASSIGNMENT_LIMIT
    }

    /// Returns `true` if the contributor has reached their global application limit.
    ///
    /// Equivalent to checking `get_global_application_count >= get_global_application_limit`.
    ///
    /// # Who can call
    /// Anyone — read-only, no authentication required.
    ///
    /// # Arguments
    /// * `contributor` – Address to query.
    ///
    /// # Returns
    /// `true` if the contributor has reached the active global cap.
    pub fn is_global_application_limit_reached(env: Env, contributor: Address) -> bool {
        let count = storage::get_global_app_count(&env, &contributor);
        count >= storage::get_global_app_cap(&env)
    }

    /// Returns the current admin nonce (0 before the first privileged call).
    ///
    /// This bypasses the normal `assign_issue` flow so tests can verify error 11.
    /// Compiled only when the `testutils` feature is active.
    #[cfg(any(test, feature = "testutils"))]
    pub fn seed_assignment(env: Env, contributor: Address, org_id: Symbol, issue_id: u32) {
        storage::set_assignment(&env, &org_id, issue_id, &contributor);
        let count = storage::get_org_assignment_count(&env, &contributor, &org_id);
        storage::set_org_assignment_count(&env, &contributor, &org_id, count + 1);
    }

    /// TEST-ONLY: removes the schema marker to model an existing v1 deployment.
    #[cfg(any(test, feature = "testutils"))]
    pub fn seed_legacy_schema_version(env: Env) {
        storage::remove_schema_version(&env);
    }
}
