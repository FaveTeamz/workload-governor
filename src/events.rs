//! Event emission helpers for WorkloadGovernor.
//!
//! Each function wraps a single `env.events().publish(topics, data)` call.
//! Topics are a 2-tuple `(event_name: Symbol, primary_actor: Address)`.
//! Data is a value-tuple whose field order matches the requirements exactly.

use soroban_sdk::{symbol_short, Address, Env, Symbol};

/// Emitted by `initialize`.
///
/// topics: `(symbol_short!("init"), admin)`
/// data:   `(admin,)`
pub(crate) fn emit_initialized(env: &Env, admin: &Address) {
    let topics = (symbol_short!("init"), admin.clone());
    let data = (admin.clone(),);
    env.events().publish(topics, data);
}

/// Emitted by `register_maintainer`.
///
/// topics: `(symbol_short!("maint_reg"), admin)`
/// data:   `(maintainer, org_id)`
pub(crate) fn emit_maintainer_registered(
    env: &Env,
    admin: &Address,
    maintainer: &Address,
    org_id: &Symbol,
) {
    let topics = (symbol_short!("maint_reg"), admin.clone());
    let data = (maintainer.clone(), org_id.clone());
    env.events().publish(topics, data);
}

/// Emitted by `apply_for_issue`.
///
/// topics: `(symbol_short!("app_sub"), contributor)`
/// data:   `(contributor, org_id, issue_id)`
pub(crate) fn emit_application_submitted(
    env: &Env,
    contributor: &Address,
    org_id: &Symbol,
    issue_id: u32,
) {
    let topics = (symbol_short!("app_sub"), contributor.clone());
    let data = (contributor.clone(), org_id.clone(), issue_id);
    env.events().publish(topics, data);
}

/// Emitted by `withdraw_application`.
///
/// topics: `(symbol_short!("app_wdw"), contributor)`
/// data:   `(contributor, org_id, issue_id)`
pub(crate) fn emit_application_withdrawn(
    env: &Env,
    contributor: &Address,
    org_id: &Symbol,
    issue_id: u32,
) {
    let topics = (symbol_short!("app_wdw"), contributor.clone());
    let data = (contributor.clone(), org_id.clone(), issue_id);
    env.events().publish(topics, data);
}

/// Emitted by `assign_issue`.
///
/// topics: `(symbol_short!("assigned"), maintainer)`
/// data:   `(maintainer, contributor, org_id, issue_id)`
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
/// topics: `(symbol_short!("completed"), maintainer)`
/// data:   `(maintainer, contributor, org_id, issue_id)`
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
/// topics: `(symbol_short!("revoked"), maintainer)`
/// data:   `(maintainer, contributor, org_id, issue_id)`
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
