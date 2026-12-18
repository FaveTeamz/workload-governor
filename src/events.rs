//! Event emission helpers for WorkloadGovernor.
//!
//! ## Standardised 3-element topic schema (#829 SC-004)
//!
//! Every event now emits a **3-element** topic tuple so the off-chain indexer
//! (`src/eventIndexer.ts`) can perform efficient RPC topic filtering without
//! needing wildcard scans:
//!
//! ```text
//! topics[0]  Symbol("WG")         — contract namespace discriminant
//! topics[1]  Symbol(<event_name>) — operation identifier
//! topics[2]  Address              — primary entity (contributor, admin, etc.)
//! ```
//!
//! The `data` field carries the remaining event-specific payload.

use soroban_sdk::{symbol_short, Address, Env, Symbol};

// Contract-wide namespace discriminant used as topics[0].
const WG: fn() -> Symbol = || symbol_short!("WG");

/// Emitted by `initialize`.
///
/// topics: `(WG, symbol_short!("init"), admin)`
/// data:   `(admin, ledger_seq)`
pub(crate) fn emit_initialized(env: &Env, admin: &Address) {
    let topics = (WG(), symbol_short!("init"), admin.clone());
    let data = (admin.clone(), env.ledger().sequence());
    env.events().publish(topics, data);
}

/// Emitted by `register_maintainer`.
///
/// topics: `(WG, symbol_short!("maint_reg"), maintainer)`
/// data:   `(admin, org_id)`
pub(crate) fn emit_maintainer_registered(
    env: &Env,
    admin: &Address,
    maintainer: &Address,
    org_id: &Symbol,
) {
    let topics = (WG(), symbol_short!("maint_reg"), maintainer.clone());
    let data = (admin.clone(), org_id.clone());
    env.events().publish(topics, data);
}

/// Emitted by `deregister_maintainer` (when implemented).
///
/// topics: `(WG, Symbol::new(env, "maint_dreg"), maintainer)`
/// data:   `(admin, org_id)`
pub(crate) fn emit_maintainer_deregistered(
    env: &Env,
    admin: &Address,
    maintainer: &Address,
    org_id: &Symbol,
) {
    let topics = (WG(), Symbol::new(env, "maint_dreg"), maintainer.clone());
    let data = (admin.clone(), org_id.clone());
    env.events().publish(topics, data);
}

/// Emitted by `apply_for_issue`.
///
/// topics: `(WG, symbol_short!("applied"), contributor)`
/// data:   `(org_id, issue_id)`
pub(crate) fn emit_application_submitted(
    env: &Env,
    contributor: &Address,
    org_id: &Symbol,
    issue_id: u32,
) {
    let topics = (WG(), symbol_short!("applied"), contributor.clone());
    let data = (org_id.clone(), issue_id);
    env.events().publish(topics, data);
}

/// Emitted by `withdraw_application`.
///
/// topics: `(WG, symbol_short!("withdrew"), contributor)`
/// data:   `(org_id, issue_id)`
pub(crate) fn emit_application_withdrawn(
    env: &Env,
    contributor: &Address,
    org_id: &Symbol,
    issue_id: u32,
) {
    let topics = (WG(), symbol_short!("withdrew"), contributor.clone());
    let data = (org_id.clone(), issue_id);
    env.events().publish(topics, data);
}

/// Emitted by `extend_application_ttl`.
///
/// topics: `(WG, symbol_short!("app_ttl"), contributor)`
/// data:   `(org_id, issue_id, timestamp)`
pub(crate) fn emit_app_ttl_extended(
    env: &Env,
    contributor: &Address,
    org_id: &Symbol,
    issue_id: u32,
) {
    let topics = (WG(), symbol_short!("app_ttl"), contributor.clone());
    let data = (org_id.clone(), issue_id, env.ledger().timestamp());
    env.events().publish(topics, data);
}

/// Emitted when the admin changes the application TTL extension configuration.
///
/// topics: `(WG, Symbol::new(env, "app_ttl_cfg"), admin)`
/// data:   `(threshold_ledgers, extend_to_ledgers)`
pub(crate) fn emit_app_ttl_config_updated(
    env: &Env,
    admin: &Address,
    threshold_ledgers: u32,
    extend_to_ledgers: u32,
) {
    let topics = (WG(), Symbol::new(env, "app_ttl_cfg"), admin.clone());
    let data = (threshold_ledgers, extend_to_ledgers);
    env.events().publish(topics, data);
}

/// Emitted by `assign_issue`.
///
/// topics: `(WG, symbol_short!("assigned"), contributor)`
/// data:   `(maintainer, org_id, issue_id)`
pub(crate) fn emit_issue_assigned(
    env: &Env,
    maintainer: &Address,
    contributor: &Address,
    org_id: &Symbol,
    issue_id: u32,
) {
    let topics = (symbol_short!("assigned"), maintainer.clone());
    let data = (
        maintainer.clone(),
        contributor.clone(),
        org_id.clone(),
        issue_id,
    );
    env.events().publish(topics, data);
}

/// Emitted by `complete_assignment`.
///
/// topics: `(WG, symbol_short!("completed"), contributor)`
/// data:   `(maintainer, org_id, issue_id)`
pub(crate) fn emit_assignment_completed(
    env: &Env,
    maintainer: &Address,
    contributor: &Address,
    org_id: &Symbol,
    issue_id: u32,
) {
    let topics = (symbol_short!("completed"), maintainer.clone());
    let data = (
        maintainer.clone(),
        contributor.clone(),
        org_id.clone(),
        issue_id,
    );
    env.events().publish(topics, data);
}

/// Emitted by `revoke_assignment`.
///
/// topics: `(WG, symbol_short!("revoked"), contributor)`
/// data:   `(maintainer, org_id, issue_id)`
pub(crate) fn emit_assignment_revoked(
    env: &Env,
    maintainer: &Address,
    contributor: &Address,
    org_id: &Symbol,
    issue_id: u32,
) {
    let topics = (symbol_short!("revoked"), maintainer.clone());
    let data = (
        maintainer.clone(),
        contributor.clone(),
        org_id.clone(),
        issue_id,
    );
    env.events().publish(topics, data);
}

pub(crate) fn emit_cap_proposal_created(
    env: &Env,
    admin: &Address,
    proposal_id: u32,
    new_cap: u32,
    deadline_ledger: u32,
) {
    let topics = (symbol_short!("cap_prop"), admin.clone());
    let data = (proposal_id, new_cap, deadline_ledger);
    env.events().publish(topics, data);
}

pub(crate) fn emit_cap_vote(env: &Env, voter: &Address, proposal_id: u32, approve: bool) {
    let topics = (symbol_short!("cap_vote"), voter.clone());
    let data = (proposal_id, approve);
    env.events().publish(topics, data);
}

pub(crate) fn emit_cap_proposal_executed(env: &Env, proposal_id: u32, new_cap: u32) {
    let topics = (symbol_short!("cap_exec"), env.current_contract_address());
    let data = (proposal_id, new_cap);
    env.events().publish(topics, data);
}

pub(crate) fn emit_schema_migrated(env: &Env, admin: &Address) {
    let topics = (symbol_short!("sch_mig"), admin.clone());
    let data = (1u32, 2u32);
    env.events().publish(topics, data);
}
