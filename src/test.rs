//! Unit tests and property-based tests for WorkloadGovernor.
//!
//! Run with:   cargo test --features testutils
//! PBT only:   cargo test --features testutils prop_
//! Unit only:  cargo test --features testutils unit_

#![cfg(test)]

// std is brought into scope via #[macro_use] extern crate std in lib.rs (cfg(test)).
use std::panic;
use std::string::String;

use soroban_sdk::{testutils::Address as _, Address, Env, Symbol, Vec};

use soroban_sdk::{
    testutils::{Address as _, Events, Ledger},
    Address, Env, Symbol,
};

use crate::{WorkloadGovernor, WorkloadGovernorClient};

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

struct TestEnv {
    env: Env,
    client: WorkloadGovernorClient<'static>,
}

impl TestEnv {
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, WorkloadGovernor);
        // SAFETY: we move `env` into the struct and keep it alive for the test's
        // duration. Box::leak gives the 'static lifetime the generated client needs.
        let env: &'static Env = std::boxed::Box::leak(std::boxed::Box::new(env));
        let client = WorkloadGovernorClient::new(env, &contract_id);
        TestEnv {
            env: env.clone(),
            client,
        }
    }

    fn org(&self, name: &str) -> Symbol {
        Symbol::new(&self.env, name)
    }
}

// ---------------------------------------------------------------------------
// UNIT TESTS — happy paths
// ---------------------------------------------------------------------------

#[test]
fn unit_full_lifecycle() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("acme");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client.apply_for_issue(&contributor, &org, &1u32);

    assert!(t.client.has_applied(&contributor, &org, &1u32));
    assert_eq!(t.client.get_global_application_count(&contributor), 1);

    t.client
        .assign_issue(&maintainer, &contributor, &org, &1u32);

    assert!(!t.client.has_applied(&contributor, &org, &1u32));
    assert!(t.client.is_assigned(&contributor, &org, &1u32));
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 1);
    assert_eq!(t.client.get_global_application_count(&contributor), 0);

    t.client
        .complete_assignment(&maintainer, &contributor, &org, &1u32);

    assert!(!t.client.is_assigned(&contributor, &org, &1u32));
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 0);
}

#[test]
fn unit_revoke_lifecycle() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("beta");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client.apply_for_issue(&contributor, &org, &42u32);
    t.client
        .assign_issue(&maintainer, &contributor, &org, &42u32);
    t.client
        .revoke_assignment(&maintainer, &contributor, &org, &42u32);

    assert!(!t.client.is_assigned(&contributor, &org, &42u32));
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 0);
}

/// #1261: `is_maintainer` is a read-only view clients can query before
/// showing maintainer-only actions.
#[test]
fn unit_is_maintainer_view() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("acme");
    let other_org = t.org("other");

    t.client.initialize(&admin);
    assert!(!t.client.is_maintainer(&maintainer, &org));

    t.client.register_maintainer(&admin, &maintainer, &org);
    assert!(t.client.is_maintainer(&maintainer, &org));
    assert!(!t.client.is_maintainer(&maintainer, &other_org));
    assert!(!t.client.is_maintainer(&contributor, &org));
}

#[test]
fn unit_withdraw_application() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("gamma");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &7u32);
    assert_eq!(t.client.get_global_application_count(&contributor), 1);

    t.client.withdraw_application(&contributor, &org, &7u32);
    assert!(!t.client.has_applied(&contributor, &org, &7u32));
    assert_eq!(t.client.get_global_application_count(&contributor), 0);
}

#[test]
fn unit_batch_withdraw_applications() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org_a = t.org("alpha");
    let org_b = t.org("bravo");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org_a, &1u32);
    t.client.apply_for_issue(&contributor, &org_b, &2u32);

    let mut applications = Vec::new(&t.env);
    applications.push_back((org_a.clone(), 1u32));
    applications.push_back((org_b.clone(), 2u32));
    t.client
        .batch_withdraw_applications(&contributor, &applications);

    assert!(!t.client.has_applied(&contributor, &org_a, &1u32));
    assert!(!t.client.has_applied(&contributor, &org_b, &2u32));
    assert_eq!(t.client.get_global_application_count(&contributor), 0);
}

#[test]
fn unit_batch_withdraw_missing_application_is_atomic() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("charlie");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &1u32);

    let mut applications = Vec::new(&t.env);
    applications.push_back((org.clone(), 1u32));
    applications.push_back((org.clone(), 2u32));
    assert_eq!(
        t.client
            .try_batch_withdraw_applications(&contributor, &applications),
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::ApplicationNotFound as u32)))
    );

    assert!(t.client.has_applied(&contributor, &org, &1u32));
    assert_eq!(t.client.get_global_application_count(&contributor), 1);
}

#[test]
fn unit_batch_withdraw_emits_an_event_for_each_application() {
    use soroban_sdk::{symbol_short, testutils::Events, TryIntoVal};

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("batch");
    t.client.initialize(&admin);
    let mut applications = Vec::new(&t.env);
    for issue_id in 1..=5 {
        t.client.apply_for_issue(&contributor, &org, &issue_id);
        applications.push_back((org.clone(), issue_id));
    }

    t.client.batch_withdraw_applications(&contributor, &applications);

    let events = t.env.events().all();
    assert_eq!(events.len(), 5);
    for (index, (_, topics, data)) in events.iter().enumerate() {
        let name: Symbol = topics.get(1).unwrap().try_into_val(&t.env).unwrap();
        let (event_org, issue): (Symbol, u32) = data.try_into_val(&t.env).unwrap();
        assert_eq!(name, symbol_short!("withdrew"));
        assert_eq!(event_org, org);
        assert_eq!(issue, index as u32 + 1);
    }
}

#[test]
fn unit_register_maintainer_idempotent() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let org = t.org("delta");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    // Second call must succeed without error (idempotent)
    t.client.register_maintainer(&admin, &maintainer, &org);
}

#[test]
fn unit_deregister_maintainer_revokes_org_authority() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let other = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("alpha");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    assert_eq!(
        t.client.try_deregister_maintainer(&other, &maintainer, &org),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            ContractError::UnauthorizedAdmin as u32
        )))
    );
    t.client.deregister_maintainer(&admin, &maintainer, &org);
    t.client.apply_for_issue(&contributor, &org, &1);
    assert_eq!(
        t.client.try_assign_issue(&maintainer, &contributor, &org, &1),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            ContractError::UnauthorizedMaintainer as u32
        )))
    );
}

#[test]
fn unit_ttl_constant_in_range() {
    use crate::storage::{APP_TTL_LEDGERS, APP_TTL_MAX, APP_TTL_MIN};
    assert!(
        APP_TTL_LEDGERS >= APP_TTL_MIN,
        "APP_TTL_LEDGERS below minimum"
    );
    assert!(
        APP_TTL_LEDGERS <= APP_TTL_MAX,
        "APP_TTL_LEDGERS exceeds maximum"
    );
}

#[cfg(wasm_available)]
#[test]
fn unit_upgrade_updates_contract_wasm_and_preserves_state() {
    const WASM: &[u8] = include_bytes!("../target/wasm32v1-none/release/workload_governor.wasm");

    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(WASM, ());
    let env: &'static Env = std::boxed::Box::leak(std::boxed::Box::new(env));
    let client = WorkloadGovernorClient::new(env, &contract_id);
    let admin = Address::generate(env);
    client.initialize(&admin);
    assert_eq!(client.get_admin_nonce(), 0u32);

    let new_wasm_hash = env.deployer().upload_contract_wasm(WASM);
    client.upgrade(&new_wasm_hash);

    assert_eq!(client.get_admin_nonce(), 1u32);
    assert_eq!(client.get_global_cap(), crate::storage::GLOBAL_APP_LIMIT);
}

#[test]
fn unit_extend_application_ttl_emits_event_without_global_count() {
    use soroban_sdk::{testutils::Events, TryIntoVal};

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("ttlzero");
    t.client.initialize(&admin);
    t.env.as_contract(&t.client.address, || {
        crate::storage::set_app_entry(&t.env, &contributor, &org, 7);
    });
    assert_eq!(t.client.get_global_application_count(&contributor), 0);

    t.client.extend_application_ttl(&contributor, &org, &7u32);

    let events = t.env.events().all();
    let (_, topics, data) = events.last().unwrap();
    assert_eq!(topics.len(), 3);
    let event_name: Symbol = topics.get(1).unwrap().try_into_val(&t.env).unwrap();
    assert_eq!(event_name, soroban_sdk::symbol_short!("app_ttl"));
    let (event_org, issue_id, _): (Symbol, u32, u64) = data.try_into_val(&t.env).unwrap();
    assert_eq!(event_org, org);
    assert_eq!(issue_id, 7);
}

#[test]
fn unit_extend_application_ttl_with_global_count() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("ttlcount");
    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &8u32);
    assert_eq!(t.client.get_global_application_count(&contributor), 1);

    t.client.extend_application_ttl(&contributor, &org, &8u32);

    assert_eq!(t.client.get_global_application_count(&contributor), 1);
}

#[test]
fn unit_application_ttl_config_defaults_and_admin_override() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);

    t.client.initialize(&admin);
    assert_eq!(
        t.client.get_app_ttl_threshold_ledgers(),
        crate::storage::APP_TTL_LEDGERS
    );
    assert_eq!(
        t.client.get_app_ttl_extend_to_ledgers(),
        crate::storage::APP_TTL_LEDGERS
    );

    t.client.set_application_ttl_config(&100u32, &500u32);
    assert_eq!(t.client.get_app_ttl_threshold_ledgers(), 100u32);
    assert_eq!(t.client.get_app_ttl_extend_to_ledgers(), 500u32);
}

#[test]
fn unit_application_ttl_config_rejects_invalid_values_without_changing_state() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    t.client.initialize(&admin);
    t.client.set_application_ttl_config(&100, &500);

    for (threshold, target) in [(0, 500), (501, 500), (1, crate::storage::APP_TTL_MAX + 1)] {
        assert_eq!(
            t.client.try_set_application_ttl_config(&threshold, &target),
            Err(Ok(soroban_sdk::Error::from_contract_error(
                ContractError::InvalidApplicationTtl as u32
            )))
        );
    }
    assert_eq!(t.client.get_app_ttl_threshold_ledgers(), 100);
    assert_eq!(t.client.get_app_ttl_extend_to_ledgers(), 500);
}

#[test]
fn unit_saturating_sub_zero_floor_global() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("floor");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &1u32);
    t.client.withdraw_application(&contributor, &org, &1u32);
    // Must be 0, never underflow
    assert_eq!(t.client.get_global_application_count(&contributor), 0);
}

#[test]
fn unit_saturating_sub_zero_floor_org() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("orgflr");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client.apply_for_issue(&contributor, &org, &1u32);
    t.client
        .assign_issue(&maintainer, &contributor, &org, &1u32);
    t.client
        .complete_assignment(&maintainer, &contributor, &org, &1u32);
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 0);
}

#[test]
fn unit_cap_vote_accepts_inclusive_deadline() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let voter = Address::generate(&t.env);
    t.env.ledger().set_sequence_number(50);

    t.client.initialize(&admin);
    t.client
        .propose_global_application_cap(&admin, &1u32, &5u32, &50u32);
    t.client.vote_on_cap_proposal(&voter, &1u32, &true);

    let proposal = t.client.get_cap_proposal(&1u32).unwrap();
    assert_eq!(proposal.yes_votes, 1);
    assert_eq!(proposal.no_votes, 0);
    assert!(!proposal.executed);
    assert_eq!(t.env.events().all().len(), 3);
}

#[test]
fn unit_cap_execution_accepts_inclusive_deadline() {
    use crate::errors::ContractError;
    use soroban_sdk::Error;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let voter = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("newcap");
    t.env.ledger().set_sequence_number(49);

    t.client.initialize(&admin);
    t.client
        .propose_global_application_cap(&admin, &1u32, &5u32, &50u32);
    t.client.vote_on_cap_proposal(&voter, &1u32, &true);
    t.env.ledger().set_sequence_number(50);

    assert_eq!(t.client.execute_cap_proposal(&1u32), 5);
    assert_eq!(t.client.get_global_application_limit(), 5);
    let proposal = t.client.get_cap_proposal(&1u32).unwrap();
    assert_eq!(proposal.yes_votes, 1);
    assert!(proposal.executed);
    assert_eq!(t.env.events().all().len(), 4);

    for issue_id in 0u32..5 {
        t.client.apply_for_issue(&contributor, &org, &issue_id);
    }
    assert_eq!(
        t.client.try_apply_for_issue(&contributor, &org, &5u32),
        Err(Ok(Error::from_contract_error(
            ContractError::GlobalApplicationLimitReached as u32
        )))
    );
}

#[test]
fn unit_expired_cap_vote_and_execution_leave_state_and_events_unchanged() {
    use crate::errors::ContractError;
    use soroban_sdk::Error;

    let vote = TestEnv::new();
    let admin = Address::generate(&vote.env);
    let voter = Address::generate(&vote.env);
    vote.env.ledger().set_sequence_number(50);
    vote.client.initialize(&admin);
    vote.client
        .propose_global_application_cap(&admin, &1u32, &5u32, &50u32);
    vote.env.ledger().set_sequence_number(51);

    let vote_event_count = vote.env.events().all().len();
    assert_eq!(
        vote.client.try_vote_on_cap_proposal(&voter, &1u32, &true),
        Err(Ok(Error::from_contract_error(
            ContractError::ProposalExpired as u32
        )))
    );
    let proposal = vote.client.get_cap_proposal(&1u32).unwrap();
    assert_eq!((proposal.yes_votes, proposal.no_votes), (0, 0));
    assert_eq!(vote.client.get_global_application_limit(), 15);
    assert_eq!(vote.env.events().all().len(), vote_event_count);

    let execute = TestEnv::new();
    let admin = Address::generate(&execute.env);
    let voter = Address::generate(&execute.env);
    execute.env.ledger().set_sequence_number(49);
    execute.client.initialize(&admin);
    execute
        .client
        .propose_global_application_cap(&admin, &1u32, &5u32, &50u32);
    execute.client.vote_on_cap_proposal(&voter, &1u32, &true);
    execute.env.ledger().set_sequence_number(51);

    let execute_event_count = execute.env.events().all().len();
    assert_eq!(
        execute.client.try_execute_cap_proposal(&1u32),
        Err(Ok(Error::from_contract_error(
            ContractError::ProposalExpired as u32
        )))
    );
    let proposal = execute.client.get_cap_proposal(&1u32).unwrap();
    assert_eq!((proposal.yes_votes, proposal.no_votes), (1, 0));
    assert!(!proposal.executed);
    assert_eq!(execute.client.get_global_application_limit(), 15);
    assert_eq!(execute.env.events().all().len(), execute_event_count);
}

#[test]
fn unit_schema_version_uses_legacy_fallback_and_read_preserves_migration_eligibility() {
    use crate::errors::ContractError;
    use soroban_sdk::Error;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    t.client.initialize(&admin);
    assert_eq!(t.client.get_schema_version(), 2);

    t.client.seed_legacy_schema_version();
    let events_before_reads = t.env.events().all().len();
    assert_eq!(t.client.get_schema_version(), 1);
    assert_eq!(t.client.get_schema_version(), 1);
    assert_eq!(t.env.events().all().len(), events_before_reads);

    assert_eq!(t.client.migrate_v1_to_v2(&admin), 2);
    assert_eq!(t.client.get_schema_version(), 2);
    assert_eq!(t.env.events().all().len(), events_before_reads + 1);
    assert_eq!(
        t.client.try_migrate_v1_to_v2(&admin),
        Err(Ok(Error::from_contract_error(
            ContractError::SchemaVersionMismatch as u32
        )))
    );
    assert_eq!(t.client.get_schema_version(), 2);
    assert_eq!(t.env.events().all().len(), events_before_reads + 1);
}

#[test]
fn unit_multi_org_independent_limits() {
    // Filling the cap in org A must not prevent assignments in org B
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let m1 = Address::generate(&t.env);
    let m2 = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org_a = t.org("orga");
    let org_b = t.org("orgb");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org_a);
    t.client.register_maintainer(&admin, &m2, &org_b);

    // Fill org_a to the cap
    for i in 0u32..4 {
        t.client.apply_for_issue(&contributor, &org_a, &(i + 1));
        t.client.assign_issue(&m1, &contributor, &org_a, &(i + 1));
    }
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org_a), 4);

    // org_b must still accept an assignment
    t.client.apply_for_issue(&contributor, &org_b, &100u32);
    t.client.assign_issue(&m2, &contributor, &org_b, &100u32);
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org_b), 1);
}

// ---------------------------------------------------------------------------
// UNIT TESTS — original ContractError variants
// ---------------------------------------------------------------------------

#[test]
#[should_panic]
fn unit_error_already_initialized() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    t.client.initialize(&admin);
    t.client.initialize(&admin); // AlreadyInitialized
}

#[test]
#[should_panic]
fn unit_error_not_initialized_apply() {
    let t = TestEnv::new();
    let contributor = Address::generate(&t.env);
    let org = t.org("org");
    t.client.apply_for_issue(&contributor, &org, &1u32); // NotInitialized
}

#[test]
#[should_panic]
fn unit_error_not_initialized_register() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let org = t.org("org");
    t.client.register_maintainer(&admin, &maintainer, &org); // NotInitialized
}

#[test]
#[should_panic]
fn unit_error_unauthorized_maintainer() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let stranger = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("org");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &1u32);
    t.client.assign_issue(&stranger, &contributor, &org, &1u32); // UnauthorizedMaintainer
}

#[test]
fn unit_error_unauthorized_maintainer_complete_assignment() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let stranger = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("org");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);

    assert_eq!(
        t.client
            .try_complete_assignment(&stranger, &contributor, &org, &1u32),
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::UnauthorizedMaintainer as u32)))
    );
}

#[test]
#[should_panic]
fn unit_error_global_application_limit_reached() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("org");

    t.client.initialize(&admin);
    for i in 1u32..=15 {
        t.client.apply_for_issue(&contributor, &org, &i);
    }
    t.client.apply_for_issue(&contributor, &org, &99u32); // GlobalApplicationLimitReached
}

#[test]
#[should_panic]
fn unit_error_org_assignment_limit_reached() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("org");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    for i in 1u32..=4 {
        t.client.apply_for_issue(&contributor, &org, &i);
        t.client.assign_issue(&maintainer, &contributor, &org, &i);
    }
    t.client.apply_for_issue(&contributor, &org, &99u32);
    t.client
        .assign_issue(&maintainer, &contributor, &org, &99u32); // OrgAssignmentLimitReached
}

#[test]
#[should_panic]
fn unit_error_duplicate_application() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("org");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &1u32);
    t.client.apply_for_issue(&contributor, &org, &1u32); // DuplicateApplication
}

#[test]
#[should_panic]
fn unit_error_application_not_found_withdraw() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("org");

    t.client.initialize(&admin);
    t.client.withdraw_application(&contributor, &org, &99u32); // ApplicationNotFound
}

#[test]
#[should_panic]
fn unit_error_application_not_found_assign() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("org");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client
        .assign_issue(&maintainer, &contributor, &org, &99u32); // ApplicationNotFound
}

#[test]
#[should_panic]
fn unit_error_assignment_not_found_complete() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("org");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client
        .complete_assignment(&maintainer, &contributor, &org, &99u32); // AssignmentNotFound
}

#[test]
fn unit_error_already_assigned() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("assigned");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client.apply_for_issue(&contributor, &org, &1u32);
    t.client.assign_issue(&maintainer, &contributor, &org, &1u32);
    t.client.apply_for_issue(&contributor, &org, &1u32);

    assert_eq!(
        t.client
            .try_assign_issue(&maintainer, &contributor, &org, &1u32),
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::AlreadyAssigned as u32)))
    );
}

#[test]
fn unit_error_assignment_not_found_revoke() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("org");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client
        .revoke_assignment(&maintainer, &contributor, &org, &99u32); // AssignmentNotFound
}

#[test]
fn unit_error_invalid_org_id() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let empty_org = Symbol::new(&t.env, "");
    let one_character_org = t.org("a");

    t.client.initialize(&admin);

    assert_eq!(
        t.client
            .try_apply_for_issue(&contributor, &empty_org, &1u32),
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::InvalidOrgId as u32)))
    );
    assert_eq!(
        t.client
            .try_apply_for_issue(&contributor, &one_character_org, &2u32),
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::InvalidOrgId as u32)))
    );
}

// ---------------------------------------------------------------------------
// UNIT TESTS — event structure
// ---------------------------------------------------------------------------

#[test]
fn unit_event_initialized_has_three_topics() {
    use soroban_sdk::testutils::Events;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    t.client.initialize(&admin);

    let events = t.env.events().all();
    let (_, topics, _): (_, soroban_sdk::Vec<soroban_sdk::Val>, soroban_sdk::Val) =
        events.last().unwrap();
    assert_eq!(topics.len(), 3, "Expected 3-element topics tuple");
}

#[test]
fn unit_event_application_submitted_has_three_topics() {
    use soroban_sdk::testutils::Events;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("evttest");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &5u32);

    let events = t.env.events().all();
    assert!(!events.is_empty());
    let (_, topics, _): (_, soroban_sdk::Vec<soroban_sdk::Val>, soroban_sdk::Val) =
        events.last().unwrap();
    assert_eq!(topics.len(), 3, "Expected 3-element topics tuple");
}

// ===========================================================================
// TESTS FOR #601 — InvalidIssueId validation
// ===========================================================================

#[test]
#[should_panic]
fn unit_error_invalid_issue_id_zero_apply() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("v");
    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &0u32); // InvalidIssueId
}

#[test]
#[should_panic]
fn unit_error_invalid_issue_id_max_apply() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("v");
    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &u32::MAX); // InvalidIssueId
}

fn fresh_client(
    org_name: &str,
) -> (
    Env,
    WorkloadGovernorClient<'static>,
    Address,
    Address,
    Address,
    Symbol,
) {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register_contract(None, WorkloadGovernor);
    let env: &'static Env = Box::leak(Box::new(env));
    let client = WorkloadGovernorClient::new(env, &contract_id);
    let admin = Address::generate(env);
    let maintainer = Address::generate(env);
    let contributor = Address::generate(env);
    let org = Symbol::new(env, org_name);
    (env.clone(), client, admin, maintainer, contributor, org)
}

#[test]
#[should_panic]
fn unit_error_invalid_issue_id_max_withdraw() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("v");
    t.client.initialize(&admin);
    t.client.withdraw_application(&contributor, &org, &u32::MAX); // InvalidIssueId
}

#[test]
#[should_panic]
fn unit_error_invalid_issue_id_zero_assign() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("v");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client.assign_issue(&maintainer, &contributor, &org, &0u32); // InvalidIssueId
}

#[test]
#[should_panic]
fn unit_error_invalid_issue_id_zero_complete() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("v");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client.complete_assignment(&maintainer, &contributor, &org, &0u32); // InvalidIssueId
}

#[test]
#[should_panic]
fn unit_error_invalid_issue_id_zero_revoke() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("v");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client.revoke_assignment(&maintainer, &contributor, &org, &0u32); // InvalidIssueId
}

#[test]
fn unit_valid_issue_id_boundaries() {
    // issue_id = 1 and u32::MAX - 1 are both valid
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("bdry");
    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &1u32);
    assert!(t.client.has_applied(&contributor, &org, &1u32));
    let high = u32::MAX - 1;
    t.client.apply_for_issue(&contributor, &org, &high);
    assert!(t.client.has_applied(&contributor, &org, &high));
}

// ===========================================================================
// TESTS FOR #602 — Storage migration v1 → v2
// ===========================================================================

#[test]
fn unit_migrate_v1_to_v2_no_entries() {
    // Migration with an empty pairs list should succeed.
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    t.client.initialize(&admin);
    let pairs: soroban_sdk::Vec<(Address, Symbol)> = soroban_sdk::Vec::new(&t.env);
    // Must succeed without panic
    t.client.migrate_v1_to_v2(&admin, &pairs);
}

#[test]
#[should_panic]
fn unit_migrate_v1_to_v2_only_once() {
    // Second call must panic with MigrationAlreadyDone.
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    t.client.initialize(&admin);
    let pairs: soroban_sdk::Vec<(Address, Symbol)> = soroban_sdk::Vec::new(&t.env);
    t.client.migrate_v1_to_v2(&admin, &pairs);
    t.client.migrate_v1_to_v2(&admin, &pairs); // MigrationAlreadyDone
}

#[test]
fn unit_migrate_v1_to_v2_event_emitted() {
    use soroban_sdk::testutils::Events;
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    t.client.initialize(&admin);
    let pairs: soroban_sdk::Vec<(Address, Symbol)> = soroban_sdk::Vec::new(&t.env);
    t.client.migrate_v1_to_v2(&admin, &pairs);
    let events = t.env.events().all();
    let (_, topics, _): (_, soroban_sdk::Vec<soroban_sdk::Val>, soroban_sdk::Val) =
        events.last().unwrap();
    assert_eq!(topics.len(), 3);
}

// ===========================================================================
// TESTS FOR #603 — Multi-sig admin threshold
// ===========================================================================

#[test]
fn unit_set_admin_threshold_2_of_3() {
    // Happy path: configure 2-of-3 multisig
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let signer1 = Address::generate(&t.env);
    let signer2 = Address::generate(&t.env);
    let signer3 = Address::generate(&t.env);
    t.client.initialize(&admin);

    let mut signers = soroban_sdk::Vec::new(&t.env);
    signers.push_back(signer1.clone());
    signers.push_back(signer2.clone());
    signers.push_back(signer3.clone());

    // Must succeed
    t.client.set_admin_threshold(&2u32, &signers);
}

#[test]
#[should_panic]
fn unit_set_admin_threshold_zero_invalid() {
    // threshold = 0 must panic with InvalidThreshold
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let signer = Address::generate(&t.env);
    t.client.initialize(&admin);

    let mut signers = soroban_sdk::Vec::new(&t.env);
    signers.push_back(signer.clone());

    t.client.set_admin_threshold(&0u32, &signers); // InvalidThreshold
}

#[test]
#[should_panic]
fn unit_set_admin_threshold_exceeds_signer_count() {
    // threshold > len(signers) must panic with InvalidThreshold
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let signer = Address::generate(&t.env);
    t.client.initialize(&admin);

    let mut signers = soroban_sdk::Vec::new(&t.env);
    signers.push_back(signer.clone());

    t.client.set_admin_threshold(&5u32, &signers); // InvalidThreshold: 5 > 1
}

#[test]
fn unit_multisig_admin_operations_succeed() {
    // After setting multi-sig, admin operations using mock_all_auths still work.
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let signer1 = Address::generate(&t.env);
    let signer2 = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let org = t.org("ms");

    t.client.initialize(&admin);

    let mut signers = soroban_sdk::Vec::new(&t.env);
    signers.push_back(signer1.clone());
    signers.push_back(signer2.clone());
    t.client.set_admin_threshold(&2u32, &signers);

    // register_maintainer must succeed since mock_all_auths satisfies all required auths
    t.client.register_maintainer(&admin, &maintainer, &org);
}

#[test]
fn unit_set_admin_threshold_event_emitted() {
    use soroban_sdk::testutils::Events;
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let s1 = Address::generate(&t.env);
    let s2 = Address::generate(&t.env);
    t.client.initialize(&admin);

    let mut signers = soroban_sdk::Vec::new(&t.env);
    signers.push_back(s1.clone());
    signers.push_back(s2.clone());
    t.client.set_admin_threshold(&1u32, &signers);

    let events = t.env.events().all();
    let (_, topics, _): (_, soroban_sdk::Vec<soroban_sdk::Val>, soroban_sdk::Val) =
        events.last().unwrap();
    assert_eq!(topics.len(), 3);
}

// ===========================================================================
// TESTS FOR #600 — Governance proposals
// ===========================================================================

#[test]
fn unit_propose_cap_change_creates_proposal() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let org = t.org("gov");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);

    let proposal_id = t.client.propose_cap_change(&maintainer, &org, &20u32);
    assert_eq!(proposal_id, 1u32);
}

#[test]
#[should_panic]
fn unit_propose_cap_change_requires_maintainer() {
    // Non-maintainer cannot create proposals
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let stranger = Address::generate(&t.env);
    let org = t.org("gov");
    t.client.initialize(&admin);
    t.client.propose_cap_change(&stranger, &org, &20u32); // UnauthorizedMaintainer
}

#[test]
fn unit_vote_cap_change_records_votes() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let m1 = Address::generate(&t.env);
    let m2 = Address::generate(&t.env);
    let m3 = Address::generate(&t.env);
    let org = t.org("gov");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org);
    t.client.register_maintainer(&admin, &m2, &org);
    t.client.register_maintainer(&admin, &m3, &org);

    let proposal_id = t.client.propose_cap_change(&m1, &org, &20u32);
    t.client.vote_cap_change(&m1, &org, &proposal_id, &true);
    t.client.vote_cap_change(&m2, &org, &proposal_id, &true);
    t.client.vote_cap_change(&m3, &org, &proposal_id, &false);
    // 2 yes, 1 no — verify no panic
}

#[test]
#[should_panic]
fn unit_vote_cap_change_duplicate_vote() {
    // Same maintainer cannot vote twice
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let m1 = Address::generate(&t.env);
    let org = t.org("gov");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org);

    let proposal_id = t.client.propose_cap_change(&m1, &org, &20u32);
    t.client.vote_cap_change(&m1, &org, &proposal_id, &true);
    t.client.vote_cap_change(&m1, &org, &proposal_id, &true); // AlreadyVoted
}

#[test]
#[should_panic]
fn unit_execute_cap_change_insufficient_quorum() {
    // Only 1 vote — quorum of 3 not met
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let m1 = Address::generate(&t.env);
    let org = t.org("gov");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org);

    let proposal_id = t.client.propose_cap_change(&m1, &org, &20u32);
    t.client.vote_cap_change(&m1, &org, &proposal_id, &true);
    t.client.execute_cap_change(&m1, &proposal_id); // QuorumNotMet
}

#[test]
#[should_panic]
fn unit_execute_cap_change_insufficient_approval() {
    // 3 votes but 1 yes, 2 no — less than 50% approval
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let m1 = Address::generate(&t.env);
    let m2 = Address::generate(&t.env);
    let m3 = Address::generate(&t.env);
    let org = t.org("gov");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org);
    t.client.register_maintainer(&admin, &m2, &org);
    t.client.register_maintainer(&admin, &m3, &org);

    let proposal_id = t.client.propose_cap_change(&m1, &org, &20u32);
    t.client.vote_cap_change(&m1, &org, &proposal_id, &true);
    t.client.vote_cap_change(&m2, &org, &proposal_id, &false);
    t.client.vote_cap_change(&m3, &org, &proposal_id, &false);
    t.client.execute_cap_change(&m1, &proposal_id); // InsufficientApproval
}

#[test]
fn unit_execute_cap_change_full_lifecycle() {
    // Propose → 3 yes votes → execute → verify cap changed
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let m1 = Address::generate(&t.env);
    let m2 = Address::generate(&t.env);
    let m3 = Address::generate(&t.env);
    let org = t.org("gov");
    let contributor = Address::generate(&t.env);
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org);
    t.client.register_maintainer(&admin, &m2, &org);
    t.client.register_maintainer(&admin, &m3, &org);

    // Default cap is 15
    assert_eq!(t.client.get_global_cap(), 15u32);

    let proposal_id = t.client.propose_cap_change(&m1, &org, &25u32);
    t.client.vote_cap_change(&m1, &org, &proposal_id, &true);
    t.client.vote_cap_change(&m2, &org, &proposal_id, &true);
    t.client.vote_cap_change(&m3, &org, &proposal_id, &true);
    t.client.execute_cap_change(&m1, &proposal_id);

    // Cap must now be 25
    assert_eq!(t.client.get_global_cap(), 25u32);

    // Verify new cap is enforced — contributor can submit up to 25 applications
    for i in 1u32..=25 {
        t.client.apply_for_issue(&contributor, &org, &i);
    }
    assert_eq!(t.client.get_global_application_count(&contributor), 25);

    // 26th must fail
    let result = panic::catch_unwind(panic::AssertUnwindSafe(|| {
        t.client.apply_for_issue(&contributor, &org, &26u32);
    }));
    assert!(result.is_err(), "Expected GlobalApplicationLimitReached at new cap");
}

#[test]
fn unit_multiple_proposals_independent() {
    // Two proposals can coexist with independent vote counts
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let m1 = Address::generate(&t.env);
    let m2 = Address::generate(&t.env);
    let m3 = Address::generate(&t.env);
    let m4 = Address::generate(&t.env);
    let org = t.org("gov");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org);
    t.client.register_maintainer(&admin, &m2, &org);
    t.client.register_maintainer(&admin, &m3, &org);
    t.client.register_maintainer(&admin, &m4, &org);

    let p1 = t.client.propose_cap_change(&m1, &org, &20u32);
    let p2 = t.client.propose_cap_change(&m2, &org, &30u32);
    assert_eq!(p1, 1u32);
    assert_eq!(p2, 2u32);

    // Vote on p1 and execute it
    t.client.vote_cap_change(&m1, &org, &p1, &true);
    t.client.vote_cap_change(&m2, &org, &p1, &true);
    t.client.vote_cap_change(&m3, &org, &p1, &true);
    t.client.execute_cap_change(&m1, &p1);
    assert_eq!(t.client.get_global_cap(), 20u32);
}

#[test]
fn unit_governance_default_cap_is_15() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    t.client.initialize(&admin);
    assert_eq!(t.client.get_global_cap(), 15u32);
}

// ---------------------------------------------------------------------------
// UNIT TESTS — #1218: complete_assignment maintainer authorization
// ---------------------------------------------------------------------------

/// An unregistered address calling complete_assignment must fail with
/// UnauthorizedMaintainer (error code 4), even when an active assignment exists.
#[test]
fn test_complete_assignment_unauthorized_maintainer() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let random_user = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("orgone");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client.apply_for_issue(&contributor, &org, &42u32);
    t.client.assign_issue(&maintainer, &contributor, &org, &42u32);

    // random_user is not a registered maintainer for org — must be rejected
    let result = t
        .client
        .try_complete_assignment(&random_user, &contributor, &org, &42u32);
    assert_eq!(
        result,
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::UnauthorizedMaintainer as u32))),
        "complete_assignment must reject an unregistered caller with UnauthorizedMaintainer"
    );

    // Assignment must still be active after the failed call
    assert!(
        t.client.is_assigned(&contributor, &org, &42u32),
        "assignment must remain active after an unauthorized complete attempt"
    );
}

/// A maintainer registered for org_2 must not be able to complete an
/// assignment that belongs to org_1.
#[test]
fn test_complete_assignment_cross_org_maintainer_rejected() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer_1 = Address::generate(&t.env);
    let maintainer_2 = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org_1 = t.org("orgalpha");
    let org_2 = t.org("orgbeta");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer_1, &org_1);
    t.client.register_maintainer(&admin, &maintainer_2, &org_2);

    // Set up an active assignment in org_1
    t.client.apply_for_issue(&contributor, &org_1, &10u32);
    t.client.assign_issue(&maintainer_1, &contributor, &org_1, &10u32);

    // maintainer_2 is registered for org_2 only — must not complete org_1's assignment
    let result = t
        .client
        .try_complete_assignment(&maintainer_2, &contributor, &org_1, &10u32);
    assert_eq!(
        result,
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::UnauthorizedMaintainer as u32))),
        "maintainer of a different org must receive UnauthorizedMaintainer"
    );

    // org_1 assignment remains active
    assert!(
        t.client.is_assigned(&contributor, &org_1, &10u32),
        "assignment must remain active after a cross-org unauthorized complete attempt"
    );
}

// ---------------------------------------------------------------------------
// UNIT TESTS — #1217: assign_issue duplicate assignment validation
// ---------------------------------------------------------------------------

/// Attempting to assign the same issue to the same contributor a second time
/// must fail with AlreadyAssigned (error code 11).
///
/// After assign_issue consumes the application entry, we re-apply and attempt
/// to assign again so that the has_assignment guard at lib.rs:283 is reached.
#[test]
fn test_assign_issue_duplicate_same_contributor_fails() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("duporg");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);

    // First assign succeeds
    t.client.apply_for_issue(&contributor, &org, &101u32);
    t.client.assign_issue(&maintainer, &contributor, &org, &101u32);
    assert!(t.client.is_assigned(&contributor, &org, &101u32));

    // Re-apply so ApplicationNotFound is not triggered before AlreadyAssigned
    t.client.apply_for_issue(&contributor, &org, &101u32);

    // Second assign must be rejected with AlreadyAssigned
    let result = t
        .client
        .try_assign_issue(&maintainer, &contributor, &org, &101u32);
    assert_eq!(
        result,
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::AlreadyAssigned as u32))),
        "assigning the same issue twice must return AlreadyAssigned (error code 11)"
    );

    // Assignment count must still be 1 (not incremented by the failed call)
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 1);
}

// ---------------------------------------------------------------------------
// UNIT TESTS — #1219: revoke_assignment state checks
// ---------------------------------------------------------------------------

/// Revoking an issue that was never assigned must fail with AssignmentNotFound
/// (error code 10). This kills the mutant at src/lib.rs:382:22 where
/// bypassing the has_assignment check would allow revocation of ghost entries.
#[test]
fn test_revoke_nonexistent_assignment_fails() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("revorg");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);

    // issue_id 999 was never applied for or assigned
    let result = t
        .client
        .try_revoke_assignment(&maintainer, &contributor, &org, &999u32);
    assert_eq!(
        result,
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::AssignmentNotFound as u32))),
        "revoking a non-existent assignment must return AssignmentNotFound (error code 10)"
    );
}

/// Revoking an assignment that was already successfully revoked must fail with
/// AssignmentNotFound. This confirms the assignment record is removed on the
/// first revocation and cannot be double-decremented.
#[test]
fn test_revoke_already_revoked_assignment_fails() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("revorg2");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client.apply_for_issue(&contributor, &org, &50u32);
    t.client.assign_issue(&maintainer, &contributor, &org, &50u32);

    // First revocation succeeds
    t.client.revoke_assignment(&maintainer, &contributor, &org, &50u32);
    assert!(!t.client.is_assigned(&contributor, &org, &50u32));
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 0);

    // Second revocation must fail with AssignmentNotFound
    let result = t
        .client
        .try_revoke_assignment(&maintainer, &contributor, &org, &50u32);
    assert_eq!(
        result,
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::AssignmentNotFound as u32))),
        "double-revoking an assignment must return AssignmentNotFound"
    );

    // Count must still be 0 — not underflowed to a negative value
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 0);
}

/// Attempting to revoke a completed assignment must fail with AssignmentNotFound
/// because complete_assignment already removed the assignment record.
/// This prevents the o_asgn counter from being double-decremented after completion.
#[test]
fn test_revoke_completed_assignment_fails() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("revorg3");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client.apply_for_issue(&contributor, &org, &75u32);
    t.client.assign_issue(&maintainer, &contributor, &org, &75u32);

    // Complete the assignment
    t.client.complete_assignment(&maintainer, &contributor, &org, &75u32);
    assert!(!t.client.is_assigned(&contributor, &org, &75u32));
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 0);

    // Attempting to revoke the now-completed assignment must fail
    let result = t
        .client
        .try_revoke_assignment(&maintainer, &contributor, &org, &75u32);
    assert_eq!(
        result,
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::AssignmentNotFound as u32))),
        "revoking a completed assignment must return AssignmentNotFound"
    );

    // Count must remain 0 — not decremented below zero
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 0);
}

// ---------------------------------------------------------------------------
// PROPERTY-BASED TESTS
// ---------------------------------------------------------------------------

use proptest::prelude::*;

use std::collections::BTreeSet;

fn arb_org_name() -> impl Strategy<Value = String> {
    "[a-z]{2,9}".prop_map(|s: String| s)
}

fn fresh_client(
    org_name: &str,
) -> (Env, WorkloadGovernorClient<'static>, Address, Address, Address, Symbol) {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register_contract(None, WorkloadGovernor);
    let env: &'static Env = std::boxed::Box::leak(std::boxed::Box::new(env));
    let client = WorkloadGovernorClient::new(env, &contract_id);
    let admin = Address::generate(env);
    let maintainer = Address::generate(env);
    let contributor = Address::generate(env);
    let org = Symbol::new(env, org_name);
    (env.clone(), client, admin, maintainer, contributor, org)
}

// Feature: workload-governor, Property 1: NotInitialized Guard
proptest! {
    #[test]
    fn prop_not_initialized_guard(org_name in arb_org_name(), issue_id in 1u32..(u32::MAX - 1)) {
        let (_, client, _, _, contributor, org) = fresh_client(&org_name);
        let result = panic::catch_unwind(panic::AssertUnwindSafe(|| {
            client.apply_for_issue(&contributor, &org, &issue_id);
        }));
        prop_assert!(result.is_err());
    }
}

// Feature: workload-governor, Property 3: register_maintainer Idempotence
proptest! {
    #[test]
    fn prop_register_maintainer_idempotent(org_name in arb_org_name()) {
        let (_, client, admin, maintainer, _, org) = fresh_client(&org_name);
        client.initialize(&admin);
        client.register_maintainer(&admin, &maintainer, &org);
        client.register_maintainer(&admin, &maintainer, &org); // must not panic
    }
}

// Feature: workload-governor, Property 5: Global Application Cap Enforcement
proptest! {
    #[test]
    fn prop_global_cap_enforced(org_name in arb_org_name()) {
        let (_, client, admin, _, contributor, org) = fresh_client(&org_name);
        client.initialize(&admin);
        for i in 1u32..=15 {
            client.apply_for_issue(&contributor, &org, &i);
        }
        prop_assert_eq!(client.get_global_application_count(&contributor), 15);
        let result = panic::catch_unwind(panic::AssertUnwindSafe(|| {
            client.apply_for_issue(&contributor, &org, &99u32);
        }));
        prop_assert!(result.is_err());
        prop_assert_eq!(client.get_global_application_count(&contributor), 15);
    }
}

// Feature: workload-governor, Property #1010: Global application count invariant
proptest! {
    #[test]
    fn prop_global_application_count_matches_pending_apps(
        operations in prop::collection::vec((0u8..3, 0u8..2, 1u32..17), 0..100)
    ) {
        let t = TestEnv::new();
        t.env.cost_estimate().budget().reset_unlimited();
        let admin = Address::generate(&t.env);
        let maintainer = Address::generate(&t.env);
        let contributor = Address::generate(&t.env);
        let orgs = [t.org("org_a"), t.org("org_b")];

        t.client.initialize(&admin);
        for org in &orgs {
            t.client.register_maintainer(&admin, &maintainer, org);
        }

        for (operation, org_index, issue_id) in operations {
            let org = &orgs[org_index as usize];
            let is_pending = t.client.has_applied(&contributor, org, &issue_id);

            match operation {
                0 if !is_pending && t.client.get_global_application_count(&contributor) < 15 => {
                    t.client.apply_for_issue(&contributor, org, &issue_id);
                }
                1 if is_pending => {
                    t.client.withdraw_application(&contributor, org, &issue_id);
                }
                2 if is_pending
                    && !t.client.is_assigned(&contributor, org, &issue_id)
                    && t.client.get_org_assignment_count(&contributor, org) < 4 =>
                {
                    t.client.assign_issue(&maintainer, &contributor, org, &issue_id);
                }
                _ => {}
            }

            let active_application_count = orgs
                .iter()
                .flat_map(|org| (1u32..17).map(move |id| (org, id)))
                .filter(|(org, id)| t.client.has_applied(&contributor, org, id))
                .count() as u32;

            prop_assert_eq!(
                t.client.get_global_application_count(&contributor),
                active_application_count,
                "global application count diverged after operation {}", operation
            );
        }
    }
}

// Feature: workload-governor, Property 6: Application Round-Trip
proptest! {
    #[test]
    fn prop_apply_round_trip(org_name in arb_org_name(), issue_id in 1u32..(u32::MAX - 1)) {
        let (_, client, admin, _, contributor, org) = fresh_client(&org_name);
        client.initialize(&admin);
        let before = client.get_global_application_count(&contributor);
        client.apply_for_issue(&contributor, &org, &issue_id);
        prop_assert!(client.has_applied(&contributor, &org, &issue_id));
        prop_assert_eq!(client.get_global_application_count(&contributor), before + 1);
    }
}

// Feature: workload-governor, Property 7: Duplicate Application Rejection
proptest! {
    #[test]
    fn prop_duplicate_application_rejected(org_name in arb_org_name(), issue_id in 1u32..(u32::MAX - 1)) {
        let (_, client, admin, _, contributor, org) = fresh_client(&org_name);
        client.initialize(&admin);
        client.apply_for_issue(&contributor, &org, &issue_id);
        let result = panic::catch_unwind(panic::AssertUnwindSafe(|| {
            client.apply_for_issue(&contributor, &org, &issue_id);
        }));
        prop_assert!(result.is_err());
    }
}

// Feature: workload-governor, Property 8: Withdrawal Round-Trip
proptest! {
    #[test]
    fn prop_withdraw_round_trip(org_name in arb_org_name(), issue_id in 1u32..(u32::MAX - 1)) {
        let (_, client, admin, _, contributor, org) = fresh_client(&org_name);
        client.initialize(&admin);
        let before = client.get_global_application_count(&contributor);
        client.apply_for_issue(&contributor, &org, &issue_id);
        client.withdraw_application(&contributor, &org, &issue_id);
        prop_assert!(!client.has_applied(&contributor, &org, &issue_id));
        prop_assert_eq!(client.get_global_application_count(&contributor), before);
    }
}

// Feature: workload-governor, Property 9: Unregistered Maintainer Rejection
proptest! {
    #[test]
    fn prop_unregistered_maintainer_rejected(org_name in arb_org_name(), issue_id in 1u32..(u32::MAX - 1)) {
        let (env, client, admin, _, contributor, org) = fresh_client(&org_name);
        let stranger = Address::generate(&env);
        client.initialize(&admin);
        client.apply_for_issue(&contributor, &org, &issue_id);
        let result = panic::catch_unwind(panic::AssertUnwindSafe(|| {
            client.assign_issue(&stranger, &contributor, &org, &issue_id);
        }));
        prop_assert!(result.is_err());
    }
}

// Feature: workload-governor, Property 10: Org Assignment Cap Enforcement
proptest! {
    #[test]
    fn prop_org_assignment_cap_enforced(org_name in arb_org_name()) {
        let (_, client, admin, maintainer, contributor, org) = fresh_client(&org_name);
        client.initialize(&admin);
        client.register_maintainer(&admin, &maintainer, &org);
        for i in 1u32..=4 {
            client.apply_for_issue(&contributor, &org, &i);
            client.assign_issue(&maintainer, &contributor, &org, &i);
        }
        prop_assert_eq!(client.get_org_assignment_count(&contributor, &org), 4);
        client.apply_for_issue(&contributor, &org, &99u32);
        let result = panic::catch_unwind(panic::AssertUnwindSafe(|| {
            client.assign_issue(&maintainer, &contributor, &org, &99u32);
        }));
        prop_assert!(result.is_err());
        prop_assert_eq!(client.get_org_assignment_count(&contributor, &org), 4);
    }
}

// Feature: workload-governor, Property 11: Assignment Round-Trip
proptest! {
    #[test]
    fn prop_assign_round_trip(org_name in arb_org_name(), issue_id in 1u32..(u32::MAX - 1)) {
        let (_, client, admin, maintainer, contributor, org) = fresh_client(&org_name);
        client.initialize(&admin);
        client.register_maintainer(&admin, &maintainer, &org);
        client.apply_for_issue(&contributor, &org, &issue_id);
        let app_count_before = client.get_global_application_count(&contributor);
        client.assign_issue(&maintainer, &contributor, &org, &issue_id);
        prop_assert!(!client.has_applied(&contributor, &org, &issue_id));
        prop_assert!(client.is_assigned(&contributor, &org, &issue_id));
        prop_assert_eq!(client.get_global_application_count(&contributor), app_count_before - 1);
        prop_assert_eq!(client.get_org_assignment_count(&contributor, &org), 1);
    }
}

// Feature: workload-governor, Property 12: Complete Is Inverse of Assign
proptest! {
    #[test]
    fn prop_complete_is_inverse_of_assign(org_name in arb_org_name(), issue_id in 1u32..(u32::MAX - 1)) {
        let (_, client, admin, maintainer, contributor, org) = fresh_client(&org_name);
        client.initialize(&admin);
        client.register_maintainer(&admin, &maintainer, &org);
        client.apply_for_issue(&contributor, &org, &issue_id);
        client.assign_issue(&maintainer, &contributor, &org, &issue_id);
        client.complete_assignment(&maintainer, &contributor, &org, &issue_id);
        prop_assert!(!client.is_assigned(&contributor, &org, &issue_id));
        prop_assert_eq!(client.get_org_assignment_count(&contributor, &org), 0);
    }
}

// Feature: workload-governor, Property 12b: Revoke Is Inverse of Assign
proptest! {
    #[test]
    fn prop_revoke_is_inverse_of_assign(org_name in arb_org_name(), issue_id in 1u32..(u32::MAX - 1)) {
        let (_, client, admin, maintainer, contributor, org) = fresh_client(&org_name);
        client.initialize(&admin);
        client.register_maintainer(&admin, &maintainer, &org);
        client.apply_for_issue(&contributor, &org, &issue_id);
        client.assign_issue(&maintainer, &contributor, &org, &issue_id);
        client.revoke_assignment(&maintainer, &contributor, &org, &issue_id);
        prop_assert!(!client.is_assigned(&contributor, &org, &issue_id));
        prop_assert_eq!(client.get_org_assignment_count(&contributor, &org), 0);
    }
}

// Feature: workload-governor, Property 13: AssignmentNotFound
proptest! {
    #[test]
    fn prop_assignment_not_found(org_name in arb_org_name(), issue_id in 1u32..(u32::MAX - 1)) {
        let (_, client, admin, maintainer, contributor, org) = fresh_client(&org_name);
        client.initialize(&admin);
        client.register_maintainer(&admin, &maintainer, &org);
        let result = panic::catch_unwind(panic::AssertUnwindSafe(|| {
            client.complete_assignment(&maintainer, &contributor, &org, &issue_id);
        }));
        prop_assert!(result.is_err());
    }
}

// Feature: workload-governor, Property 15: Read-Only Queries Are Immutable
proptest! {
    #[test]
    fn prop_read_only_queries_are_immutable(org_name in arb_org_name(), issue_id in 1u32..(u32::MAX - 1)) {
        let (_, client, admin, _, contributor, org) = fresh_client(&org_name);
        client.initialize(&admin);
        client.apply_for_issue(&contributor, &org, &issue_id);

        let count_before = client.get_global_application_count(&contributor);
        let has_before = client.has_applied(&contributor, &org, &issue_id);

        // Multiple read calls must leave state identical
        let _ = client.get_global_application_count(&contributor);
        let _ = client.get_org_assignment_count(&contributor, &org);
        let _ = client.has_applied(&contributor, &org, &issue_id);
        let _ = client.is_assigned(&contributor, &org, &issue_id);

        prop_assert_eq!(client.get_global_application_count(&contributor), count_before);
        prop_assert_eq!(client.has_applied(&contributor, &org, &issue_id), has_before);
    }
}

// Feature: workload-governor, Property 16: Storage Key Collision Freedom
#[test]
fn prop_storage_key_collision_freedom() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("coltest");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client.apply_for_issue(&contributor, &org, &1u32);
    t.client.assign_issue(&maintainer, &contributor, &org, &1u32);

    // All six storage categories return correct, independent values
    assert_eq!(t.client.get_global_application_count(&contributor), 0); // consumed by assign
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 1);
    assert!(!t.client.has_applied(&contributor, &org, &1u32)); // consumed by assign
    assert!(t.client.is_assigned(&contributor, &org, &1u32));
}

// Feature: workload-governor, Property #601: Invalid issue_id rejected for all entry points
proptest! {
    #[test]
    fn prop_invalid_issue_id_rejected(org_name in arb_org_name()) {
        let (_, client, admin, _, contributor, org) = fresh_client(&org_name);
        client.initialize(&admin);

        // issue_id = 0 must be rejected
        let r0 = panic::catch_unwind(panic::AssertUnwindSafe(|| {
            client.apply_for_issue(&contributor, &org, &0u32);
        }));
        prop_assert!(r0.is_err(), "issue_id = 0 should be rejected");

        // issue_id = u32::MAX must be rejected
        let rmax = panic::catch_unwind(panic::AssertUnwindSafe(|| {
            client.apply_for_issue(&contributor, &org, &u32::MAX);
        }));
        prop_assert!(rmax.is_err(), "issue_id = u32::MAX should be rejected");
    }
}

// Feature: workload-governor, Property #601: Valid issue_ids accepted
proptest! {
    #[test]
    fn prop_valid_issue_ids_accepted(org_name in arb_org_name(), issue_id in 1u32..(u32::MAX - 1)) {
        let (_, client, admin, _, contributor, org) = fresh_client(&org_name);
        client.initialize(&admin);
        // Any issue_id in [1, u32::MAX) should be accepted
        client.apply_for_issue(&contributor, &org, &issue_id);
        prop_assert!(client.has_applied(&contributor, &org, &issue_id));
    }
}

// Feature: workload-governor, Property #602: Migration callable only once
proptest! {
    #[test]
    fn prop_migration_idempotency_guarded(org_name in arb_org_name()) {
        let (env, client, admin, _, _, _) = fresh_client(&org_name);
        client.initialize(&admin);
        let pairs: soroban_sdk::Vec<(Address, Symbol)> = soroban_sdk::Vec::new(&env);
        client.migrate_v1_to_v2(&admin, &pairs);
        // Second call must always panic
        let result = panic::catch_unwind(panic::AssertUnwindSafe(|| {
            client.migrate_v1_to_v2(&admin, &pairs);
        }));
        prop_assert!(result.is_err(), "migration must be callable only once");
    }
}

// Feature: workload-governor, Property #600: Default global cap is 15
proptest! {
    #[test]
    fn prop_governance_default_cap_is_15(org_name in arb_org_name()) {
        let (_, client, admin, _, _, _) = fresh_client(&org_name);
        client.initialize(&admin);
        prop_assert_eq!(client.get_global_cap(), 15u32);
    }
}

// Feature: workload-governor, Issue #1226: Global application counter state machine
proptest! {
    #![proptest_config(ProptestConfig::with_cases(500))]

    #[test]
    fn prop_global_cap_invariants(
        actions in proptest::collection::vec(
            (0u8..3u8, 1u32..30u32, 0u8..2u8),
            1..80,
        )
    ) {
        let (env, client, admin, maintainer, contributor, org_a) =
            fresh_client("orga");
        let org_b = Symbol::new(&env, "orgb");
        env.cost_estimate().budget().reset_unlimited();

        client.initialize(&admin);
        client.register_maintainer(&admin, &maintainer, &org_a);
        client.register_maintainer(&admin, &maintainer, &org_b);

        let mut shadow: BTreeSet<(u8, u32)> = BTreeSet::new();

        for (action, issue_id, org_index) in actions {
            let org = if org_index == 0 { org_a.clone() } else { org_b.clone() };
            let key = (org_index, issue_id);

            match action {
                0 => {
                    let result = panic::catch_unwind(panic::AssertUnwindSafe(|| {
                        client.apply_for_issue(&contributor, &org, &issue_id);
                    }));
                    if result.is_ok() {
                        shadow.insert(key);
                    }
                }
                1 => {
                    let result = panic::catch_unwind(panic::AssertUnwindSafe(|| {
                        client.withdraw_application(&contributor, &org, &issue_id);
                    }));
                    if result.is_ok() {
                        shadow.remove(&key);
                    }
                }
                _ => {
                    let result = panic::catch_unwind(panic::AssertUnwindSafe(|| {
                        client.assign_issue(&maintainer, &contributor, &org, &issue_id);
                    }));
                    if result.is_ok() {
                        shadow.remove(&key);
                    }
                }
            }

            let count = client.get_global_application_count(&contributor);
            prop_assert!(count <= 15, "global application count exceeded 15");
            prop_assert_eq!(count as usize, shadow.len(), "counter drift");

            for (indexed_org, indexed_issue) in &shadow {
                let checked_org = if *indexed_org == 0 {
                    org_a.clone()
                } else {
                    org_b.clone()
                };
                prop_assert!(
                    client.has_applied(&contributor, &checked_org, indexed_issue),
                    "shadow application is missing on-chain"
                );
            }
        }
    }
}

// ---------------------------------------------------------------------------
// #828 SC-003 — Admin nonce tracking and replay protection
// ---------------------------------------------------------------------------

/// After initialization the nonce starts at 0. The first privileged call
/// (register_maintainer) increments it to 1.
#[test]
fn unit_sc003_nonce_starts_at_zero() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    t.client.initialize(&admin);
    // initialize does NOT call require_admin_auth (auth is on the `admin` param
    // directly), so the nonce stays at 0 until the first require_admin_auth call.
    assert_eq!(t.client.get_admin_nonce(), 0u32);
}

/// Each call to a privileged admin function increments the nonce by 1.
#[test]
fn unit_sc003_nonce_increments_on_privileged_call() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let org = t.org("noncetestorg");

    t.client.initialize(&admin);
    assert_eq!(t.client.get_admin_nonce(), 0u32);

    t.client.register_maintainer(&admin, &maintainer, &org);
    assert_eq!(t.client.get_admin_nonce(), 1u32);

    t.client.register_maintainer(&admin, &maintainer, &org); // idempotent second call
    assert_eq!(t.client.get_admin_nonce(), 2u32);
}

/// Multiple distinct privileged actions each advance the nonce monotonically.
#[test]
fn unit_sc003_nonce_monotonically_increasing() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let org1 = t.org("orga");
    let org2 = t.org("orgb");

    t.client.initialize(&admin);

    t.client.register_maintainer(&admin, &maintainer, &org1);
    let n1 = t.client.get_admin_nonce();

    t.client.register_maintainer(&admin, &maintainer, &org2);
    let n2 = t.client.get_admin_nonce();

    assert!(n2 > n1, "nonce must increase on every privileged call");
    assert_eq!(n2, n1 + 1);
}

/// AdminActionExecuted event is emitted by every privileged call and contains
/// the new (post-increment) nonce value.
#[test]
fn unit_sc003_admin_action_executed_event_emitted() {
    use soroban_sdk::testutils::Events;
    use soroban_sdk::{TryIntoVal, Val, Vec as SdkVec};

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let org = t.org("eventorg");

    t.client.initialize(&admin);
    let events_before = t.env.events().all().len();

    t.client.register_maintainer(&admin, &maintainer, &org);

    let all = t.env.events().all();
    // There must be at least 2 events: MaintainerRegistered + AdminActionExecuted
    assert!(
        all.len() > events_before,
        "at least one new event must be emitted by register_maintainer"
    );

    // Find the AdminActionExecuted event (topic[1] == "adm_act")
    let adm_act_sym = soroban_sdk::symbol_short!("adm_act");
    let adm_event = all.iter().find(|(_, topics, _): &(_, SdkVec<Val>, Val)| {
        let event_name: Result<Symbol, _> = topics.get(1).unwrap().try_into_val(&t.env);
        event_name == Ok(adm_act_sym.clone())
    });

    assert!(
        adm_event.is_some(),
        "AdminActionExecuted (adm_act) event must be emitted by register_maintainer"
    );

    // Verify data contains the new nonce (1 after first privileged call)
    let (_, _, data) = adm_event.unwrap();
    let (nonce,): (u32,) = data.try_into_val(&t.env).unwrap();
    assert_eq!(nonce, 1u32, "AdminActionExecuted data must contain the new nonce (1)");
}

/// Simulated replay: calling the same privileged function again re-uses a
/// different nonce, so a stale auth cannot satisfy the new nonce. We verify
/// the nonce advances strictly.
#[test]
fn unit_sc003_nonce_prevents_replay() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let org = t.org("replayorg");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    let nonce_after_first = t.client.get_admin_nonce();

    // Second call (simulating a "replayed" invocation) advances nonce again
    t.client.register_maintainer(&admin, &maintainer, &org);
    let nonce_after_second = t.client.get_admin_nonce();

    assert_ne!(
        nonce_after_first, nonce_after_second,
        "nonce must differ between calls; a replayed auth would bind to the old nonce \
         and therefore be rejected by the Stellar auth framework"
    );
}

// ---------------------------------------------------------------------------
// MUTATION KILL TESTS — Issue #1062
//
// These tests are specifically written to catch the 7 mutants that survived
// the previous mutation run (score 75%, 7 missed out of 28).
//
// Each test is named after the mutant it kills and documents exactly which
// observable behaviour would change if the mutant were live.
// ---------------------------------------------------------------------------

/// Mutant: `replace WorkloadGovernor::upgrade with ()`
///
/// If `upgrade` becomes a no-op, calling it must still require initialization
/// (the guard fires first). We verify the guard fires when uninitialized, and
/// that it does NOT fire when initialized (i.e. the auth guard is run).
///
/// Note: in the Soroban test environment `update_current_contract_wasm` is a
/// no-op stub, so we test the auth and initialization guards that surround it.
#[test]
fn unit_mutant_upgrade_requires_initialized() {
    use crate::errors::ContractError;
    let t = TestEnv::new();
    let new_wasm_hash = soroban_sdk::BytesN::from_array(&t.env, &[0u8; 32]);

    // Without initialize(), upgrade must panic with NotInitialized.
    let result = t.client.try_upgrade(&new_wasm_hash);
    assert_eq!(
        result,
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::NotInitialized as u32))),
        "upgrade must panic NotInitialized when contract is not initialized"
    );
}

#[test]
fn unit_mutant_upgrade_rejects_missing_wasm() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    t.client.initialize(&admin);

    // withdraw_application: issue 10 was pending pre-upgrade
    t.client
        .withdraw_application(&t.contributor, &t.org, &10u32);
    assert!(!t.client.has_applied(&t.contributor, &t.org, &10u32));
    assert_eq!(t.client.get_global_application_count(&t.contributor), 1);

/// Mutant: `replace == with != in WorkloadGovernor::assign_issue` (line 283)
///
/// The mutated line is:
///   `if new_app_count == 0 { storage::remove_global_app_count(...) }`
/// changed to:
///   `if new_app_count != 0 { storage::remove_global_app_count(...) }`
///
/// With the mutant alive: after assigning the ONLY application (count 1→0),
/// the counter key is removed when it should stay, and set when it should be
/// removed. The observable effect: `get_global_application_count` returns the
/// wrong value immediately after a single assign_issue.
///
/// This test checks that the counter is exactly 0 after assigning the only
/// outstanding application (1 → 0 path) and that no leftover value persists.
#[test]
fn unit_mutant_assign_global_count_zero_branch() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("mutassign");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);

    // Single application then single assign — exercises new_app_count == 0 branch.
    t.client.apply_for_issue(&contributor, &org, &1u32);
    assert_eq!(t.client.get_global_application_count(&contributor), 1);

    // register_maintainer: still works post-upgrade
    let new_maintainer = Address::generate(&t.env);
    let new_org = Symbol::new(&t.env, "neworg");
    t.client
        .register_maintainer(&t.admin, &new_maintainer, &new_org);
    // verify: new maintainer can accept an application
    t.client.apply_for_issue(&t.contributor, &new_org, &1u32);
    t.client
        .assign_issue(&new_maintainer, &t.contributor, &new_org, &1u32);
    assert!(t.client.is_assigned(&t.contributor, &new_org, &1u32));

    // After assigning the only application, global count must be exactly 0.
    // Mutant (== → !=) would set it to 1 instead of removing it, returning 1.
    assert_eq!(
        t.client.get_global_application_capacity(&t.contributor),
        crate::storage::GLOBAL_APP_LIMIT - t.client.get_global_application_count(&t.contributor)
    );
}

/// Mutant: `replace == with != in WorkloadGovernor::assign_issue` (line 283) — multi-app path.
///
/// When multiple applications exist (count N > 1), assigning one must
/// decrement to N-1, not remove the counter entirely.
#[test]
fn unit_mutant_assign_global_count_nonzero_branch() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("mutassign2");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);

    // Apply for 3 issues, then assign one — exercises new_app_count != 0 branch.
    t.client.apply_for_issue(&contributor, &org, &10u32);
    t.client.apply_for_issue(&contributor, &org, &11u32);
    t.client.apply_for_issue(&contributor, &org, &12u32);
    assert_eq!(t.client.get_global_application_count(&contributor), 3);

    t.client.assign_issue(&maintainer, &contributor, &org, &10u32);

    // Count must be 2, not 0.
    assert_eq!(
        t.client.get_global_application_count(&contributor),
        2,
        "global app count must be 2 (not 0) after assigning one of three applications"
    );
}

/// Mutant: `replace == with != in WorkloadGovernor::complete_assignment` (line 333)
///
/// The mutated line is:
///   `if new_count == 0 { storage::remove_org_assignment_count(...) }`
/// changed to:
///   `if new_count != 0 { storage::remove_org_assignment_count(...) }`
///
/// With the mutant alive: after completing the ONLY assignment (count 1→0),
/// the counter key would be set to 0 (not removed) or vice versa. Observable
/// effect: `get_org_assignment_count` returns wrong value after the last
/// complete_assignment.
#[test]
fn unit_mutant_complete_org_count_zero_branch() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("mutcomplete");

    // Global cap: 1 pending (issue 10) already from fixture; need 14 more.
    for i in 31u32..45 {
        t.client.apply_for_issue(&t.contributor, &t.org, &i);
    }
    assert_eq!(t.client.get_global_application_count(&t.contributor), 15);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        t.client.apply_for_issue(&t.contributor, &t.org, &99u32);
    }));
    assert!(
        result.is_err(),
        "global cap must still be enforced post-upgrade"
    );

    // Org assignment cap: issue 20 is already assigned (count=1).
    // Free up global slots, then assign 3 more to reach cap of 4.
    for i in 31u32..34 {
        t.client
            .assign_issue(&t.maintainer, &t.contributor, &t.org, &i);
    }
    assert_eq!(t.client.get_org_assignment_count(&t.contributor, &t.org), 4);
    // issue 34 is still a pending application (applied in the loop above)
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        t.client
            .assign_issue(&t.maintainer, &t.contributor, &t.org, &34u32);
    }));
    assert!(
        result.is_err(),
        "org assignment cap must still be enforced post-upgrade"
    );
}

/// Mutant: `replace == with != in WorkloadGovernor::complete_assignment` — multi-assignment path.
///
/// When 2 assignments exist and one is completed, count must go from 2 to 1.
#[test]
fn unit_mutant_complete_org_count_nonzero_branch() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("mutcomplete2");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);

    // Two apply → assign cycles, then complete one.
    t.client.apply_for_issue(&contributor, &org, &20u32);
    t.client.apply_for_issue(&contributor, &org, &21u32);
    t.client.assign_issue(&maintainer, &contributor, &org, &20u32);
    t.client.assign_issue(&maintainer, &contributor, &org, &21u32);
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 2);

    t.client.complete_assignment(&maintainer, &contributor, &org, &20u32);

    // Count must be 1, not 0.
    assert_eq!(
        t.client.get_org_assignment_count(&contributor, &org),
        1,
        "org assignment count must be 1 (not 0) after completing one of two assignments"
    );
}

/// Mutant: `replace == with != in WorkloadGovernor::revoke_assignment` (line 382)
///
/// Same as the complete_assignment mutant but for revoke. Observable effect:
/// `get_org_assignment_count` returns wrong value after the last revoke.
#[test]
fn unit_mutant_revoke_org_count_zero_branch() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("mutrevoke");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);

    // Single apply → assign → revoke — exercises new_count == 0 branch.
    t.client.apply_for_issue(&contributor, &org, &1u32);
    t.client
        .assign_issue(&maintainer, &contributor, &org, &1u32);

    // The existing application and assignment storage categories remain independent.
    assert_eq!(t.client.get_global_application_count(&contributor), 0); // consumed by assign
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 1);
    assert!(!t.client.has_applied(&contributor, &org, &1u32)); // consumed by assign
    assert!(t.client.is_assigned(&contributor, &org, &1u32));
}

// ---------------------------------------------------------------------------
// ERROR CASES — legacy ContractError variants (codes 1–11)
//
// Uses try_* client methods which return:
//   Result<Result<T, ConversionError>, Result<soroban_sdk::Error, InvokeError>>
//
// Errors raised via panic_with_error! (codes 1,2,4,6,7,8,9,10,11) surface as:
//   Err(Ok(soroban_sdk::Error::from_contract_error(code as u32)))
//
// Errors 3 and 5 are guarded by require_auth() which raises a host Auth error
// (Err(Err(...))), not a ContractError. Those are tested with #[should_panic].
// ---------------------------------------------------------------------------

mod error_cases {
    use soroban_sdk::{testutils::Address as _, Address, Env, Error, Symbol};

    t.client.revoke_assignment(&maintainer, &contributor, &org, &1u32);

    // Org assignment count must be exactly 0.
    assert_eq!(
        t.client.get_org_assignment_count(&contributor, &org),
        0,
        "org assignment count must be 0 after revoking the only assignment"
    );
}

/// Mutant: `replace == with != in WorkloadGovernor::revoke_assignment` — multi-assignment path.
#[test]
fn unit_mutant_revoke_org_count_nonzero_branch() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("mutrevoke2");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);

    // Two apply → assign cycles, then revoke one.
    t.client.apply_for_issue(&contributor, &org, &30u32);
    t.client.apply_for_issue(&contributor, &org, &31u32);
    t.client.assign_issue(&maintainer, &contributor, &org, &30u32);
    t.client.assign_issue(&maintainer, &contributor, &org, &31u32);
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 2);

    t.client.revoke_assignment(&maintainer, &contributor, &org, &30u32);

    // Count must be 1, not 0.
    assert_eq!(
        t.client.get_org_assignment_count(&contributor, &org),
        1,
        "org assignment count must be 1 (not 0) after revoking one of two assignments"
    );
}

/// Mutant: `replace WorkloadGovernor::extend_application_ttl with ()` (line 425)
///
/// If the function becomes a no-op, calling it on a missing application would
/// NOT panic — the ApplicationNotFound guard would be silently bypassed.
///
/// This test verifies that extend_application_ttl panics with ApplicationNotFound
/// when called for a non-existent application.
#[test]
fn unit_mutant_extend_ttl_guard_fires_on_missing_application() {
    use crate::errors::ContractError;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("mutextend");

    t.client.initialize(&admin);

    // No apply_for_issue — calling extend must return ApplicationNotFound.
    let result = t.client.try_extend_application_ttl(&contributor, &org, &99u32);
    assert_eq!(
        result,
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::ApplicationNotFound as u32))),
        "extend_application_ttl must panic ApplicationNotFound when no application exists"
    );
}

/// Mutant: `delete ! in WorkloadGovernor::extend_application_ttl` (line 425:12)
///
/// The mutated condition flips `!has_app_entry` → `has_app_entry`, meaning the
/// panic fires when the entry DOES exist (the opposite of the intended guard).
/// Observable effect: extend_application_ttl panics when called on a VALID
/// application instead of succeeding.
///
/// This test verifies the happy path: extend succeeds when the application exists.
#[test]
fn unit_mutant_extend_ttl_succeeds_when_application_exists() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("mutextend2");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &55u32);

        client.initialize(&admin);
        for i in 0u32..15 {
            client.apply_for_issue(&contributor, &o, &i);
        }
        let result = client.try_apply_for_issue(&contributor, &o, &99u32);
        assert_eq!(
            result,
            Err(Ok(ce(ContractError::GlobalApplicationLimitReached)))
        );
    }

    // Application must still be present after the TTL extension.
    assert!(
        t.client.has_applied(&contributor, &org, &55u32),
        "application must still exist after extend_application_ttl"
    );
}

        client.initialize(&admin);
        client.register_maintainer(&admin, &maintainer, &o);
        for i in 0u32..4 {
            client.apply_for_issue(&contributor, &o, &i);
            client.assign_issue(&maintainer, &contributor, &o, &i);
        }
        client.apply_for_issue(&contributor, &o, &99u32);
        let result = client.try_assign_issue(&maintainer, &contributor, &o, &99u32);
        assert_eq!(
            result,
            Err(Ok(ce(ContractError::OrgAssignmentLimitReached)))
        );
    }

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("mutextend3");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &77u32);

    // Count must be 1 (> 0) after applying.
    assert_eq!(t.client.get_global_application_count(&contributor), 1);

    let ttl_ledgers = crate::storage::APP_TTL_LEDGERS;

    // Advance to just before expiry, then extend.
    t.env.ledger().set_sequence_number(ttl_ledgers - 1);
    assert!(t.client.has_applied(&contributor, &org, &77u32));

    // Extend TTL while the count is > 0 — this should bump the global count TTL.
    // Mutant (> → ==) would skip this bump because count (1) != 0.
    t.client.extend_application_ttl(&contributor, &org, &77u32);

    // Advance well past the original TTL — count should still be accessible.
    t.env.ledger().set_sequence_number(ttl_ledgers + 1000);
    assert!(
        t.client.has_applied(&contributor, &org, &77u32),
        "application must survive past original TTL after extend_application_ttl"
    );

    // Global count must also still be accessible (TTL was bumped).
    // With the mutant alive the count key expires and returns 0.
    assert_eq!(
        t.client.get_global_application_count(&contributor),
        1,
        "global app count must still be 1 after TTL extension (count TTL must have been bumped)"
    );
}
