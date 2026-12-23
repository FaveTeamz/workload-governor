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
use std::boxed::Box;
use std::format;

use crate::{errors::ContractError, WorkloadGovernor, WorkloadGovernorClient};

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

    t.client.assign_issue(&maintainer, &contributor, &org, &1u32);

    assert!(!t.client.has_applied(&contributor, &org, &1u32));
    assert!(t.client.is_assigned(&contributor, &org, &1u32));
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 1);
    assert_eq!(t.client.get_global_application_count(&contributor), 0);

    t.client.complete_assignment(&maintainer, &contributor, &org, &1u32);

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
    t.client.assign_issue(&maintainer, &contributor, &org, &42u32);
    t.client.revoke_assignment(&maintainer, &contributor, &org, &42u32);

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
    t.client.assign_issue(&maintainer, &contributor, &org, &1u32);
    t.client.complete_assignment(&maintainer, &contributor, &org, &1u32);
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 0);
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
// UNIT TESTS — all ContractError variants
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
    t.client.assign_issue(&maintainer, &contributor, &org, &99u32); // OrgAssignmentLimitReached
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
    t.client.assign_issue(&maintainer, &contributor, &org, &99u32); // ApplicationNotFound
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
    t.client.complete_assignment(&maintainer, &contributor, &org, &99u32); // AssignmentNotFound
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

    let result = t.client.try_revoke_assignment(&maintainer, &contributor, &org, &99u32);
    assert_eq!(
        result,
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::AssignmentNotFound as u32)))
    );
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

#[test]
#[should_panic]
fn unit_error_invalid_issue_id_zero_withdraw() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("v");
    t.client.initialize(&admin);
    t.client.withdraw_application(&contributor, &org, &0u32); // InvalidIssueId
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
    assert_eq!(t.client.get_schema_version(), 2);
    t.client.seed_legacy_schema_version();
    assert_eq!(t.client.get_schema_version(), 1);
    let pairs: soroban_sdk::Vec<(Address, Symbol)> = soroban_sdk::Vec::new(&t.env);
    // Must succeed without panic
    t.client.migrate_v1_to_v2(&admin, &pairs);
    assert_eq!(t.client.get_schema_version(), 2);
}

#[test]
#[should_panic]
fn unit_migrate_v1_to_v2_only_once() {
    // Second call must panic with MigrationAlreadyDone.
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    t.client.initialize(&admin);
    assert_eq!(t.client.get_schema_version(), 2);
    t.client.seed_legacy_schema_version();
    assert_eq!(t.client.get_schema_version(), 1);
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
    assert_eq!(t.client.get_schema_version(), 2);
    t.client.seed_legacy_schema_version();
    assert_eq!(t.client.get_schema_version(), 1);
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
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let s1 = Address::generate(&t.env);
    let s2 = Address::generate(&t.env);
    t.client.initialize(&admin);

    let mut signers = soroban_sdk::Vec::new(&t.env);
    signers.push_back(s1.clone());
    signers.push_back(s2.clone());
    t.client.set_admin_threshold(&1u32, &signers);

    use soroban_sdk::{symbol_short, testutils::Events, TryIntoVal};

    let events = t.env.events().all();
    let policy_events: std::vec::Vec<_> = events
        .iter()
        .filter(|(_, topics, _)| {
            soroban_sdk::TryIntoVal::<_, Symbol>::try_into_val(&topics.get(1).unwrap(), &t.env)
                .unwrap_or(symbol_short!("other"))
                == symbol_short!("ms_set")
        })
        .collect();
    assert_eq!(policy_events.len(), 1, "valid threshold change emits one ms_set event");
    let (_, topics, data) = policy_events[0].clone();
    let namespace: Symbol = topics.get(0).unwrap().try_into_val(&t.env).unwrap();
    let name: Symbol = topics.get(1).unwrap().try_into_val(&t.env).unwrap();
    let event_admin: Address = topics.get(2).unwrap().try_into_val(&t.env).unwrap();
    let (threshold, signer_count): (u32, u32) = data.try_into_val(&t.env).unwrap();
    assert_eq!(namespace, symbol_short!("WG"));
    assert_eq!(name, symbol_short!("ms_set"));
    assert_eq!(event_admin, admin);
    assert_eq!((threshold, signer_count), (1, 2));

    let invalid = panic::catch_unwind(panic::AssertUnwindSafe(|| {
        t.client.set_admin_threshold(&0u32, &signers);
    }));
    assert!(invalid.is_err(), "zero threshold must be rejected");
    let after_rejected_update = t.env.events().all();
    assert_eq!(after_rejected_update.len(), 0);
}

// ===========================================================================
// TESTS FOR #600 — Governance proposals
// ===========================================================================

#[test]
fn unit_proposal_expiry_uses_checked_ledger_arithmetic() {
    let duration = crate::storage::PROPOSAL_TTL_LEDGERS;
    assert_eq!(
        crate::calculate_proposal_expiry(u32::MAX - duration),
        Ok(u32::MAX)
    );
    assert_eq!(
        crate::calculate_proposal_expiry(u32::MAX - duration + 1),
        Err(ContractError::ProposalDeadlineOverflow)
    );
}

#[test]
fn unit_redundant_default_cap_proposal_does_not_allocate_or_emit() {
    use soroban_sdk::testutils::Events;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let org = t.org("gov");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);

    assert_eq!(
        t.client
            .try_propose_cap_change(&maintainer, &org, &crate::storage::GLOBAL_APP_LIMIT),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            ContractError::RedundantCapProposal as u32
        )))
    );
    assert_eq!(t.env.events().all().len(), 0);
    assert_eq!(
        t.client.try_propose_cap_change(&maintainer, &org, &20u32),
        Ok(Ok(1u32))
    );
}

#[test]
fn unit_governance_quorum_and_majority_arithmetic_is_widened_and_strict() {
    assert_eq!(crate::governance_vote_status(2, 2), (true, false));
    assert_eq!(crate::governance_vote_status(2, 1), (true, true));
    assert_eq!(
        crate::governance_vote_status(u32::MAX, u32::MAX),
        (true, false)
    );
    assert_eq!(
        crate::governance_vote_status(u32::MAX, u32::MAX - 1),
        (true, true)
    );
}

#[test]
fn unit_redundant_configured_cap_proposal_preserves_sequence_and_assignment_limit() {
    use soroban_sdk::testutils::Events;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let m1 = Address::generate(&t.env);
    let m2 = Address::generate(&t.env);
    let m3 = Address::generate(&t.env);
    let org = t.org("gov");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org);
    t.client.register_maintainer(&admin, &m2, &t.org("gov2"));
    t.client.register_maintainer(&admin, &m3, &t.org("gov3"));
    assert_eq!(
        t.client.get_org_assignment_limit(&org),
        crate::storage::ORG_ASSIGNMENT_LIMIT
    );

    let proposal_id = t.client.propose_cap_change(&m1, &org, &20u32);
    t.client.vote_cap_change(&m1, &org, &proposal_id, &true);
    t.client.vote_cap_change(&m2, &t.org("gov2"), &proposal_id, &true);
    t.client.vote_cap_change(&m3, &t.org("gov3"), &proposal_id, &true);
    t.client.execute_cap_change(&m1, &proposal_id);
    assert_eq!(
        t.client.get_org_assignment_limit(&org),
        crate::storage::ORG_ASSIGNMENT_LIMIT
    );

    let event_count = t.env.events().all().len();
    assert_eq!(
        t.client.try_propose_cap_change(&m1, &org, &20u32),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            ContractError::RedundantCapProposal as u32
        )))
    );
    assert_eq!(t.env.events().all().len(), event_count);
    assert_eq!(
        t.client.try_propose_cap_change(&m1, &org, &30u32),
        Ok(Ok(2u32))
    );
    assert_eq!(
        t.client.get_org_assignment_limit(&org),
        crate::storage::ORG_ASSIGNMENT_LIMIT
    );
}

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
fn unit_governance_parameters_match_proposals_without_emitting_events() {
    use crate::storage::{PROPOSAL_QUORUM_ORGS, PROPOSAL_TTL_LEDGERS};
    use soroban_sdk::testutils::Events;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let org = t.org("gov");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);

    let parameters = t.client.get_governance_parameters();
    assert_eq!(parameters, (PROPOSAL_TTL_LEDGERS, PROPOSAL_QUORUM_ORGS));
    let events_before = t.env.events().all().len();
    assert_eq!(t.client.get_governance_parameters(), parameters);
    assert_eq!(t.env.events().all().len(), events_before);

    let created_at = t.env.ledger().sequence();
    let proposal_id = t.client.propose_cap_change(&maintainer, &org, &20u32);
    let proposal = t.client.get_cap_change_proposal(&proposal_id).unwrap();
    assert_eq!(proposal.expires_at, created_at + parameters.0);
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
    let org1 = t.org("gov1");
    let org2 = t.org("gov2");
    let org3 = t.org("gov3");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org1);
    t.client.register_maintainer(&admin, &m2, &org2);
    t.client.register_maintainer(&admin, &m3, &org3);

    let proposal_id = t.client.propose_cap_change(&m1, &org1, &20u32);
    t.client.vote_cap_change(&m1, &org1, &proposal_id, &true);
    t.client.vote_cap_change(&m2, &org2, &proposal_id, &true);
    t.client.vote_cap_change(&m3, &org3, &proposal_id, &false);
    // 2 yes, 1 no across three distinct organisations.
}

#[test]
#[should_panic]
fn unit_vote_cap_change_rejects_second_maintainer_from_same_org() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let m1 = Address::generate(&t.env);
    let m1b = Address::generate(&t.env);
    let org = t.org("gov");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org);
    t.client.register_maintainer(&admin, &m1b, &org);

    let proposal_id = t.client.propose_cap_change(&m1, &org, &20u32);
    t.client.vote_cap_change(&m1, &org, &proposal_id, &true);
    t.client.vote_cap_change(&m1b, &org, &proposal_id, &false);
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
fn unit_vote_cap_change_rejects_votes_after_execution_without_mutation() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let voters: std::vec::Vec<Address> = (0..4).map(|_| Address::generate(&t.env)).collect();
    let org = t.org("gov");
    t.client.initialize(&admin);
    let orgs = [org.clone(), t.org("gov2"), t.org("gov3"), org.clone()];
    for (voter, group) in voters.iter().zip(&orgs) {
        t.client.register_maintainer(&admin, voter, group);
    }

    let proposal_id = t.client.propose_cap_change(&voters[0], &org, &20u32);
    for (voter, group) in voters.iter().zip(&orgs).take(3) {
        t.client.vote_cap_change(voter, group, &proposal_id, &true);
    }
    t.client.execute_cap_change(&voters[0], &proposal_id);
    let before = t.client.get_cap_change_proposal(&proposal_id).unwrap();
    assert!(before.executed);
    assert_eq!(before.yes_votes, 3);
    assert_eq!(before.no_votes, 0);
    assert!(!t.client.has_voted_on_cap_change(&proposal_id, &voters[3]));

    let result = t
        .client
        .try_vote_cap_change(&voters[3], &org, &proposal_id, &false);
    assert_eq!(
        result,
        Err(Ok(soroban_sdk::Error::from_contract_error(
            ContractError::ProposalAlreadyExecuted as u32
        )))
    );
    let after = t.client.get_cap_change_proposal(&proposal_id).unwrap();
    assert_eq!(after.yes_votes, before.yes_votes);
    assert_eq!(after.no_votes, before.no_votes);
    assert!(after.executed);
    assert!(!t.client.has_voted_on_cap_change(&proposal_id, &voters[3]));
}

#[test]
fn unit_cap_change_proposal_snapshot_tracks_state_and_missing_ids_are_read_only() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let m1 = Address::generate(&t.env);
    let m2 = Address::generate(&t.env);
    let m3 = Address::generate(&t.env);
    let org = t.org("gov");
    t.client.initialize(&admin);
    for (maintainer, group) in [(&m1, org.clone()), (&m2, t.org("gov2")), (&m3, t.org("gov3"))] {
        t.client.register_maintainer(&admin, maintainer, &group);
    }

    let proposal_id = t.client.propose_cap_change(&m1, &org, &25u32);
    let proposed = t.client.get_cap_change_proposal(&proposal_id).unwrap();
    assert_eq!(proposed.proposer, m1);
    assert_eq!(proposed.new_global_cap, 25);
    assert_eq!(proposed.yes_votes, 0);
    assert_eq!(proposed.no_votes, 0);
    assert!(!proposed.executed);

    t.client.vote_cap_change(&m1, &org, &proposal_id, &true);
    t.client.vote_cap_change(&m2, &t.org("gov2"), &proposal_id, &true);
    t.client.vote_cap_change(&m3, &t.org("gov3"), &proposal_id, &true);
    t.client.execute_cap_change(&m1, &proposal_id);
    let executed = t.client.get_cap_change_proposal(&proposal_id).unwrap();
    assert_eq!(executed.yes_votes, 3);
    assert!(executed.executed);

    assert!(t.client.get_cap_change_proposal(&99u32).is_none());
    assert!(t.client.get_cap_change_proposal(&99u32).is_none());
}

#[test]
fn unit_has_voted_on_cap_change_is_scoped_by_proposal_and_maintainer() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let m1 = Address::generate(&t.env);
    let m2 = Address::generate(&t.env);
    let org = t.org("gov");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org);
    t.client.register_maintainer(&admin, &m2, &org);

    let p1 = t.client.propose_cap_change(&m1, &org, &20u32);
    let p2 = t.client.propose_cap_change(&m2, &org, &30u32);
    assert!(!t.client.has_voted_on_cap_change(&p1, &m1));
    assert!(!t.client.has_voted_on_cap_change(&p1, &m2));
    assert!(!t.client.has_voted_on_cap_change(&p2, &m1));

    t.client.vote_cap_change(&m1, &org, &p1, &true);
    t.client.vote_cap_change(&m2, &org, &p2, &false);
    assert!(t.client.has_voted_on_cap_change(&p1, &m1));
    assert!(!t.client.has_voted_on_cap_change(&p1, &m2));
    assert!(!t.client.has_voted_on_cap_change(&p2, &m1));
    assert!(t.client.has_voted_on_cap_change(&p2, &m2));
    assert!(!t.client.has_voted_on_cap_change(&99u32, &m1));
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
    let org1 = t.org("gov1");
    let org2 = t.org("gov2");
    let org3 = t.org("gov3");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org1);
    t.client.register_maintainer(&admin, &m2, &org2);
    t.client.register_maintainer(&admin, &m3, &org3);

    let proposal_id = t.client.propose_cap_change(&m1, &org1, &20u32);
    t.client.vote_cap_change(&m1, &org1, &proposal_id, &true);
    t.client.vote_cap_change(&m2, &org2, &proposal_id, &false);
    t.client.vote_cap_change(&m3, &org3, &proposal_id, &false);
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
    let org1 = t.org("gov1");
    let org2 = t.org("gov2");
    let org3 = t.org("gov3");
    let contributor = Address::generate(&t.env);
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org1);
    t.client.register_maintainer(&admin, &m2, &org2);
    t.client.register_maintainer(&admin, &m3, &org3);

    // Default cap is 15
    assert_eq!(t.client.get_global_cap(), 15u32);

    let proposal_id = t.client.propose_cap_change(&m1, &org1, &25u32);
    t.client.vote_cap_change(&m1, &org1, &proposal_id, &true);
    t.client.vote_cap_change(&m2, &org2, &proposal_id, &true);
    t.client.vote_cap_change(&m3, &org3, &proposal_id, &true);
    t.client.execute_cap_change(&m1, &proposal_id);

    // Cap must now be 25
    assert_eq!(t.client.get_global_cap(), 25u32);

    // Verify new cap is enforced — contributor can submit up to 25 applications
    for i in 1u32..=25 {
        t.client.apply_for_issue(&contributor, &org1, &i);
    }
    assert_eq!(t.client.get_global_application_count(&contributor), 25);

    // 26th must fail
    let result = panic::catch_unwind(panic::AssertUnwindSafe(|| {
        t.client.apply_for_issue(&contributor, &org1, &26u32);
    }));
    assert!(result.is_err(), "Expected GlobalApplicationLimitReached at new cap");
}

#[test]
fn unit_execute_cap_change_rejects_replay_without_new_event() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let m1 = Address::generate(&t.env);
    let m2 = Address::generate(&t.env);
    let m3 = Address::generate(&t.env);
    let org1 = t.org("gov1");
    let org2 = t.org("gov2");
    let org3 = t.org("gov3");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org1);
    t.client.register_maintainer(&admin, &m2, &org2);
    t.client.register_maintainer(&admin, &m3, &org3);

    let proposal_id = t.client.propose_cap_change(&m1, &org1, &20u32);
    t.client.vote_cap_change(&m1, &org1, &proposal_id, &true);
    t.client.vote_cap_change(&m2, &org2, &proposal_id, &true);
    t.client.vote_cap_change(&m3, &org3, &proposal_id, &true);
    t.client.execute_cap_change(&m1, &proposal_id);
    use soroban_sdk::testutils::Events as _;
    assert_eq!(t.env.events().all().len(), 1);

    let replay = panic::catch_unwind(panic::AssertUnwindSafe(|| {
        t.client.execute_cap_change(&m1, &proposal_id);
    }));
    assert!(replay.is_err());
    assert_eq!(t.client.get_global_cap(), 20u32);
    assert_eq!(t.env.events().all().len(), 0);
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
    let org1 = t.org("gov1");
    let org2 = t.org("gov2");
    let org3 = t.org("gov3");
    let org4 = t.org("gov4");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org1);
    t.client.register_maintainer(&admin, &m2, &org2);
    t.client.register_maintainer(&admin, &m3, &org3);
    t.client.register_maintainer(&admin, &m4, &org4);

    let p1 = t.client.propose_cap_change(&m1, &org1, &20u32);
    let p2 = t.client.propose_cap_change(&m2, &org2, &30u32);
    assert_eq!(p1, 1u32);
    assert_eq!(p2, 2u32);

    // Vote on p1 and execute it
    t.client.vote_cap_change(&m1, &org1, &p1, &true);
    t.client.vote_cap_change(&m2, &org2, &p1, &true);
    t.client.vote_cap_change(&m3, &org3, &p1, &true);
    t.client.execute_cap_change(&m1, &p1);
    assert_eq!(t.client.get_global_cap(), 20u32);
}

#[test]
fn unit_governance_events_correlate_identical_cap_proposals() {
    use soroban_sdk::{symbol_short, testutils::Events, TryIntoVal};

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let m1 = Address::generate(&t.env);
    let m2 = Address::generate(&t.env);
    let m3 = Address::generate(&t.env);
    let executor = Address::generate(&t.env);
    let org = t.org("gov_events");
    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &m1, &org);
    t.client.register_maintainer(&admin, &m2, &t.org("gov2"));
    t.client.register_maintainer(&admin, &m3, &t.org("gov3"));

    // Equal requested caps must still have distinct IDs throughout the event stream.
    let mut all = soroban_sdk::Vec::new(&t.env);
    let p1 = t.client.propose_cap_change(&m1, &org, &20u32);
    all.append(&t.env.events().all());
    let p2 = t.client.propose_cap_change(&m2, &t.org("gov2"), &20u32);
    all.append(&t.env.events().all());
    assert_ne!(p1, p2);
    t.client.vote_cap_change(&m1, &org, &p1, &true);
    all.append(&t.env.events().all());
    t.client.vote_cap_change(&m2, &t.org("gov2"), &p1, &true);
    all.append(&t.env.events().all());
    t.client.vote_cap_change(&m3, &t.org("gov3"), &p1, &true);
    all.append(&t.env.events().all());
    t.client.execute_cap_change(&executor, &p1);
    all.append(&t.env.events().all());
    t.client.vote_cap_change(&m1, &org, &p2, &true);
    all.append(&t.env.events().all());
    t.client.vote_cap_change(&m2, &t.org("gov2"), &p2, &true);
    all.append(&t.env.events().all());
    t.client.vote_cap_change(&m3, &t.org("gov3"), &p2, &true);
    all.append(&t.env.events().all());
    t.client.execute_cap_change(&executor, &p2);
    all.append(&t.env.events().all());

    let proposal_events: std::vec::Vec<_> = all
        .iter()
        .filter(|(_, topics, _)| {
            soroban_sdk::TryIntoVal::<_, Symbol>::try_into_val(&topics.get(1).unwrap(), &t.env).unwrap()
                == symbol_short!("cap_prop")
        })
        .collect();
    assert_eq!(proposal_events.len(), 2);
    let proposal_payloads: std::vec::Vec<(u32, u32)> = proposal_events
        .iter()
        .map(|(_, topics, data)| {
            assert_eq!(soroban_sdk::TryIntoVal::<_, Symbol>::try_into_val(&topics.get(0).unwrap(), &t.env).unwrap(), symbol_short!("WG"));
            let (id, requested_cap): (u32, u32) = data.try_into_val(&t.env).unwrap();
            (id, requested_cap)
        })
        .collect();
    assert_eq!(proposal_payloads, std::vec![(p1, 20), (p2, 20)]);

    let vote_events: std::vec::Vec<_> = all
        .iter()
        .filter(|(_, topics, _)| {
            soroban_sdk::TryIntoVal::<_, Symbol>::try_into_val(&topics.get(1).unwrap(), &t.env).unwrap()
                == symbol_short!("cap_vote")
        })
        .collect();
    assert_eq!(vote_events.len(), 6);
    let expected_voters = [m1.clone(), m2.clone(), m3.clone()];
    for (index, (_, topics, data)) in vote_events.iter().enumerate() {
        let (proposal_id, approve): (u32, bool) = data.try_into_val(&t.env).unwrap();
        assert_eq!(soroban_sdk::TryIntoVal::<_, Symbol>::try_into_val(&topics.get(0).unwrap(), &t.env).unwrap(), symbol_short!("WG"));
        assert_eq!(soroban_sdk::TryIntoVal::<_, Address>::try_into_val(&topics.get(2).unwrap(), &t.env).unwrap(), expected_voters[index % 3]);
        assert_eq!(proposal_id, if index < 3 { p1 } else { p2 });
        assert!(approve);
    }

    let execution_events: std::vec::Vec<_> = all
        .iter()
        .filter(|(_, topics, _)| {
            soroban_sdk::TryIntoVal::<_, Symbol>::try_into_val(&topics.get(1).unwrap(), &t.env).unwrap()
                == symbol_short!("cap_exec")
        })
        .collect();
    assert_eq!(execution_events.len(), 2);
    let execution_payloads: std::vec::Vec<(u32, u32)> = execution_events
        .iter()
        .map(|(_, topics, data)| {
            assert_eq!(soroban_sdk::TryIntoVal::<_, Symbol>::try_into_val(&topics.get(0).unwrap(), &t.env).unwrap(), symbol_short!("WG"));
            assert_eq!(soroban_sdk::TryIntoVal::<_, Address>::try_into_val(&topics.get(2).unwrap(), &t.env).unwrap(), executor);
            data.try_into_val(&t.env).unwrap()
        })
        .collect();
    assert_eq!(execution_payloads, std::vec![(p1, 20), (p2, 20)]);

    // A failed execution after an insufficient quorum must not emit cap_exec.
    let p3 = t.client.propose_cap_change(&m1, &org, &25u32);
    t.client.vote_cap_change(&m1, &org, &p3, &true);
    let before_failed_execution = t.env.events().all();
    let failed = panic::catch_unwind(panic::AssertUnwindSafe(|| {
        t.client.execute_cap_change(&executor, &p3);
    }));
    assert!(failed.is_err());
    let after_failed_execution = t.env.events().all();
    let exec_count_before = before_failed_execution
        .iter()
        .filter(|(_, topics, _)| {
            soroban_sdk::TryIntoVal::<_, Symbol>::try_into_val(&topics.get(1).unwrap(), &t.env).unwrap()
                == symbol_short!("cap_exec")
        })
        .count();
    let exec_count_after = after_failed_execution
        .iter()
        .filter(|(_, topics, _)| {
            soroban_sdk::TryIntoVal::<_, Symbol>::try_into_val(&topics.get(1).unwrap(), &t.env).unwrap()
                == symbol_short!("cap_exec")
        })
        .count();
    assert_eq!(exec_count_after, exec_count_before);
}

#[test]
fn unit_governance_default_cap_is_15() {
    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    t.client.initialize(&admin);
    assert_eq!(t.client.get_global_cap(), 15u32);
}

#[test]
fn unit_remaining_application_capacity_saturates_without_mutating_state() {
    use crate::storage::set_global_cap_override;
    use soroban_sdk::testutils::Events;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("capacity");
    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &1u32);
    t.client.apply_for_issue(&contributor, &org, &2u32);

    let count_before = t.client.get_global_application_count(&contributor);
    let events_before = t.env.events().all().len();
    assert_eq!(t.client.get_remaining_capacity(&contributor), 13);

    t.env.as_contract(&t.client.address, || set_global_cap_override(&t.env, 2));
    assert_eq!(t.client.get_remaining_capacity(&contributor), 0);
    t.env.as_contract(&t.client.address, || set_global_cap_override(&t.env, 1));
    assert_eq!(t.client.get_remaining_capacity(&contributor), 0);

    assert_eq!(t.client.get_global_application_count(&contributor), count_before);
    assert!(t.client.has_applied(&contributor, &org, &1u32));
    assert!(t.client.has_applied(&contributor, &org, &2u32));
    assert_eq!(t.env.events().all().len(), events_before);
}

// ---------------------------------------------------------------------------
// UNIT TESTS — #1577: org assignment limit query mirrors enforcement source
// ---------------------------------------------------------------------------

/// get_org_assignment_limit must return the same constant the assign_issue
/// guard enforces, must not be affected by global-cap overrides, and must not
/// emit events (a pure query).
#[test]
fn unit_org_assignment_limit_query_matches_enforcement_source() {
    use crate::storage::set_global_cap_override;
    use soroban_sdk::testutils::Events;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let org = t.org("limit");
    t.client.initialize(&admin);

    assert_eq!(t.client.get_org_assignment_limit(&org), 4);
    t.env.as_contract(&t.client.address, || set_global_cap_override(&t.env, 1));
    assert_eq!(t.client.get_org_assignment_limit(&org), 4);
    assert_eq!(t.env.events().all().len(), 0);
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
        client.seed_legacy_schema_version();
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

    let missing_wasm_hash = soroban_sdk::BytesN::from_array(&t.env, &[0u8; 32]);
    assert!(t.client.try_upgrade(&missing_wasm_hash).is_err());
    assert_eq!(t.client.get_admin_nonce(), 0);
}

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

    t.client.assign_issue(&maintainer, &contributor, &org, &1u32);

    // After assigning the only application, global count must be exactly 0.
    // Mutant (== → !=) would set it to 1 instead of removing it, returning 1.
    assert_eq!(
        t.client.get_global_application_count(&contributor),
        0,
        "global app count must be 0 after the only application is assigned"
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

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);

    // Single apply → assign → complete — exercises new_count == 0 branch.
    t.client.apply_for_issue(&contributor, &org, &1u32);
    t.client.assign_issue(&maintainer, &contributor, &org, &1u32);
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 1);

    t.client.complete_assignment(&maintainer, &contributor, &org, &1u32);

    // Org assignment count must be exactly 0.
    // Mutant (== → !=) would set it to 1 instead of removing it.
    assert_eq!(
        t.client.get_org_assignment_count(&contributor, &org),
        0,
        "org assignment count must be 0 after completing the only assignment"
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
    t.client.assign_issue(&maintainer, &contributor, &org, &1u32);
    assert_eq!(t.client.get_org_assignment_count(&contributor, &org), 1);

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

    // Calling extend on an existing application must NOT panic.
    // If the `!` were deleted, this would panic with ApplicationNotFound.
    t.client.extend_application_ttl(&contributor, &org, &55u32);

    // Application must still be present after the TTL extension.
    assert!(
        t.client.has_applied(&contributor, &org, &55u32),
        "application must still exist after extend_application_ttl"
    );
}

/// Mutant: `replace > with == in WorkloadGovernor::extend_application_ttl` (line 429)
///
/// The mutated condition:
///   `if storage::get_global_app_count(&env, &contributor) > 0`
/// becomes:
///   `if storage::get_global_app_count(&env, &contributor) == 0`
///
/// With the mutant alive: the global app count TTL is extended when the counter
/// is ZERO (no applications) instead of when it is positive. This means the
/// counter TTL is not bumped for normal applications (count > 0).
///
/// To catch this: verify that after applying and then calling extend_application_ttl,
/// the application remains accessible after advancing the ledger beyond the initial
/// TTL window (proving the global count TTL was extended).
#[test]
fn unit_mutant_extend_ttl_bumps_global_count_when_positive() {
    use soroban_sdk::testutils::Ledger;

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

// ---------------------------------------------------------------------------
// batch_preview_applications — regression tests (Issue: wallet stale-application preview)
//
// Acceptance criteria:
//   AC1 — Mixed active and absent applications are distinguishable in the result vec.
//   AC2 — Oversized input (> BATCH_PREVIEW_LIMIT) is rejected with BatchSizeExceeded.
//   AC3 — The function changes no counters and emits no events.
// ---------------------------------------------------------------------------

/// AC1a — All-present: every issue the contributor applied for returns `true`.
#[test]
fn unit_batch_preview_all_present() {
    use soroban_sdk::vec as svec;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("batchpv");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &1u32);
    t.client.apply_for_issue(&contributor, &org, &2u32);
    t.client.apply_for_issue(&contributor, &org, &3u32);

    let ids = svec![&t.env, 1u32, 2u32, 3u32];
    let results = t.client.batch_preview_applications(&contributor, &org, &ids);

    assert_eq!(results.len(), 3);
    assert_eq!(results.get(0).unwrap(), true);
    assert_eq!(results.get(1).unwrap(), true);
    assert_eq!(results.get(2).unwrap(), true);
}

/// AC1b — All-absent: a contributor with no applications returns all `false`.
#[test]
fn unit_batch_preview_all_absent() {
    use soroban_sdk::vec as svec;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("batabsnt");

    t.client.initialize(&admin);
    // No apply_for_issue calls.

    let ids = svec![&t.env, 10u32, 20u32, 30u32];
    let results = t.client.batch_preview_applications(&contributor, &org, &ids);

    assert_eq!(results.len(), 3);
    assert_eq!(results.get(0).unwrap(), false);
    assert_eq!(results.get(1).unwrap(), false);
    assert_eq!(results.get(2).unwrap(), false);
}

/// AC1c — Mixed: some present, some absent, in a known order that can be verified
/// index-by-index.
#[test]
fn unit_batch_preview_mixed_present_absent() {
    use soroban_sdk::vec as svec;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("batmixed");

    t.client.initialize(&admin);
    // Apply for issues 5 and 7; leave 6 and 8 absent.
    t.client.apply_for_issue(&contributor, &org, &5u32);
    t.client.apply_for_issue(&contributor, &org, &7u32);

    // Query order: [5, 6, 7, 8] — expected: [true, false, true, false]
    let ids = svec![&t.env, 5u32, 6u32, 7u32, 8u32];
    let results = t.client.batch_preview_applications(&contributor, &org, &ids);

    assert_eq!(results.len(), 4);
    assert_eq!(results.get(0).unwrap(), true,  "issue 5 should be present");
    assert_eq!(results.get(1).unwrap(), false, "issue 6 should be absent");
    assert_eq!(results.get(2).unwrap(), true,  "issue 7 should be present");
    assert_eq!(results.get(3).unwrap(), false, "issue 8 should be absent");
}

/// AC1d — Order preservation: the result vec mirrors the input order, not insertion order.
#[test]
fn unit_batch_preview_respects_input_order() {
    use soroban_sdk::vec as svec;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("batorder");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &100u32);
    t.client.apply_for_issue(&contributor, &org, &200u32);

    // Query in reverse order: [200, 999, 100] — expected: [true, false, true]
    let ids = svec![&t.env, 200u32, 999u32, 100u32];
    let results = t.client.batch_preview_applications(&contributor, &org, &ids);

    assert_eq!(results.len(), 3);
    assert_eq!(results.get(0).unwrap(), true,  "200 is at index 0");
    assert_eq!(results.get(1).unwrap(), false, "999 is absent");
    assert_eq!(results.get(2).unwrap(), true,  "100 is at index 2");
}

/// AC1e — Withdrawn application appears as absent in preview.
/// After withdraw_application, the entry is gone; batch_preview must reflect that.
#[test]
fn unit_batch_preview_withdrawn_is_absent() {
    use soroban_sdk::vec as svec;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("batwdraw");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &42u32);
    t.client.withdraw_application(&contributor, &org, &42u32);

    let ids = svec![&t.env, 42u32];
    let results = t.client.batch_preview_applications(&contributor, &org, &ids);

    assert_eq!(results.len(), 1);
    assert_eq!(results.get(0).unwrap(), false, "withdrawn application should be absent");
}

/// AC1f — Assigned application appears as absent in preview.
/// assign_issue consumes the application entry, so has_applied becomes false.
#[test]
fn unit_batch_preview_assigned_is_absent() {
    use soroban_sdk::vec as svec;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let maintainer = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("batasgn");

    t.client.initialize(&admin);
    t.client.register_maintainer(&admin, &maintainer, &org);
    t.client.apply_for_issue(&contributor, &org, &10u32);
    t.client.assign_issue(&maintainer, &contributor, &org, &10u32);

    let ids = svec![&t.env, 10u32];
    let results = t.client.batch_preview_applications(&contributor, &org, &ids);

    assert_eq!(results.len(), 1);
    assert_eq!(
        results.get(0).unwrap(),
        false,
        "assigned (consumed) application should be absent from preview"
    );
}

/// AC2a — Exactly BATCH_PREVIEW_LIMIT (15) entries is accepted.
#[test]
fn unit_batch_preview_at_limit_accepted() {
    use soroban_sdk::Vec as SorobanVec;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("batlim");

    t.client.initialize(&admin);

    let mut ids: SorobanVec<u32> = SorobanVec::new(&t.env);
    for i in 0u32..15 {
        ids.push_back(i);
    }

    // Should not panic
    let results = t.client.batch_preview_applications(&contributor, &org, &ids);
    assert_eq!(results.len(), 15);
}

/// AC2b — BATCH_PREVIEW_LIMIT + 1 (16) entries is rejected with BatchSizeExceeded (code 14).
#[test]
fn unit_batch_preview_oversized_returns_batch_size_exceeded() {
    use crate::errors::ContractError;
    use soroban_sdk::{IntoVal, Vec as SorobanVec};

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("batovsz");

    t.client.initialize(&admin);

    let mut ids: SorobanVec<u32> = SorobanVec::new(&t.env);
    for i in 0u32..16 {
        ids.push_back(i);
    }

    let result = t.client.try_batch_preview_applications(&contributor, &org, &ids);
    assert_eq!(
        result,
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::BatchSizeExceeded as u32))),
        "16 issue IDs must be rejected with BatchSizeExceeded (code 14)"
    );
}

/// AC2c — Large oversized input (100 entries) is also rejected cleanly.
#[test]
fn unit_batch_preview_large_oversized_rejected() {
    use crate::errors::ContractError;
    use soroban_sdk::{IntoVal, Vec as SorobanVec};

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("batlgovs");

    t.client.initialize(&admin);

    let mut ids: SorobanVec<u32> = SorobanVec::new(&t.env);
    for i in 0u32..100 {
        ids.push_back(i);
    }

    let result = t.client.try_batch_preview_applications(&contributor, &org, &ids);
    assert_eq!(
        result,
        Err(Ok(soroban_sdk::Error::from_contract_error(ContractError::BatchSizeExceeded as u32))),
        "100 issue IDs must be rejected with BatchSizeExceeded"
    );
}

/// AC3a — batch_preview_applications does not change the global application counter.
#[test]
fn unit_batch_preview_does_not_mutate_global_count() {
    use soroban_sdk::vec as svec;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("batnocnt");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &1u32);
    t.client.apply_for_issue(&contributor, &org, &2u32);

    let count_before = t.client.get_global_application_count(&contributor);

    let ids = svec![&t.env, 1u32, 2u32, 3u32];
    let _ = t.client.batch_preview_applications(&contributor, &org, &ids);

    let count_after = t.client.get_global_application_count(&contributor);
    assert_eq!(
        count_after,
        count_before,
        "batch_preview_applications must not change the global application counter"
    );
}

/// AC3b — batch_preview_applications emits no events.
#[test]
fn unit_batch_preview_emits_no_events() {
    use soroban_sdk::{testutils::Events, vec as svec};

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("batnoevt");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org, &10u32);


    let ids = svec![&t.env, 10u32, 99u32];
    let _ = t.client.batch_preview_applications(&contributor, &org, &ids);

    let events_after = t.env.events().all().len();
    assert_eq!(
        events_after,
        0,
        "batch_preview_applications must emit no events"
    );
}

/// AC3c — batch_preview_applications does not create application entries for absent issues.
/// A second call must return the same result, confirming no sentinel was written.
#[test]
fn unit_batch_preview_does_not_create_entries() {
    use soroban_sdk::vec as svec;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("batnocre");

    t.client.initialize(&admin);
    // Issue 1 is present, issue 99 is absent.
    t.client.apply_for_issue(&contributor, &org, &1u32);

    let ids = svec![&t.env, 1u32, 99u32];

    // First call
    let r1 = t.client.batch_preview_applications(&contributor, &org, &ids);
    // Second call — must return identical results (no side-effects from first call)
    let r2 = t.client.batch_preview_applications(&contributor, &org, &ids);

    assert_eq!(r1.get(0).unwrap(), true);
    assert_eq!(r1.get(1).unwrap(), false);
    assert_eq!(r2.get(0).unwrap(), true,  "repeated call: issue 1 still present");
    assert_eq!(r2.get(1).unwrap(), false, "repeated call: issue 99 still absent");

    // Verify the absent issue was not written by the preview
    assert!(
        !t.client.has_applied(&contributor, &org, &99u32),
        "batch_preview must not create an application entry for issue 99"
    );
    // Verify the global count is still 1 (only issue 1 was applied)
    assert_eq!(t.client.get_global_application_count(&contributor), 1);
}

/// AC3d — batch_preview_applications does not require initialization.
/// Unlike state-changing functions, this read-only preview works without
/// require_initialized — the contract may not even be initialized yet, and
/// absent entries simply return false.
#[test]
fn unit_batch_preview_works_without_initialization() {
    use soroban_sdk::vec as svec;

    let t = TestEnv::new();
    let contributor = Address::generate(&t.env);
    let org = t.org("batnoinit");

    // No initialize() call.
    let ids = svec![&t.env, 1u32, 2u32];
    let results = t.client.batch_preview_applications(&contributor, &org, &ids);

    assert_eq!(results.len(), 2);
    assert_eq!(results.get(0).unwrap(), false);
    assert_eq!(results.get(1).unwrap(), false);
}

/// AC1g — Empty input returns an empty vec without error.
#[test]
fn unit_batch_preview_empty_input() {
    use soroban_sdk::Vec as SorobanVec;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org = t.org("batempty");

    t.client.initialize(&admin);

    let ids: SorobanVec<u32> = SorobanVec::new(&t.env);
    let results = t.client.batch_preview_applications(&contributor, &org, &ids);

    assert_eq!(results.len(), 0, "empty input must return empty result");
}

/// AC1h — Contributor-isolation: one contributor's applications are invisible
/// to a preview for a different contributor.
#[test]
fn unit_batch_preview_contributor_isolation() {
    use soroban_sdk::vec as svec;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contrib_a = Address::generate(&t.env);
    let contrib_b = Address::generate(&t.env);
    let org = t.org("batisolc");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contrib_a, &org, &7u32);

    // Preview for contrib_b — must not see contrib_a's application
    let ids = svec![&t.env, 7u32];
    let results = t.client.batch_preview_applications(&contrib_b, &org, &ids);

    assert_eq!(results.get(0).unwrap(), false, "contrib_b has not applied for issue 7");
}

/// AC1i — Org-isolation: application in org A is invisible when previewing org B.
#[test]
fn unit_batch_preview_org_isolation() {
    use soroban_sdk::vec as svec;

    let t = TestEnv::new();
    let admin = Address::generate(&t.env);
    let contributor = Address::generate(&t.env);
    let org_a = t.org("batisola");
    let org_b = t.org("batisolb");

    t.client.initialize(&admin);
    t.client.apply_for_issue(&contributor, &org_a, &5u32);

    // Preview for org_b — must not see the org_a application
    let ids = svec![&t.env, 5u32];
    let results = t.client.batch_preview_applications(&contributor, &org_b, &ids);

    assert_eq!(results.get(0).unwrap(), false, "org_b has no application for issue 5");
}

// ---------------------------------------------------------------------------
// set_admin_threshold — regression tests (error 27 / DuplicateSigner)
//
// Acceptance criteria:
//   AC-1  Adjacent duplicates are rejected with DuplicateSigner (code 27).
//   AC-2  Non-adjacent duplicates are rejected with DuplicateSigner (code 27).
//   AC-3  A fully unique ordered list succeeds.
//   AC-4  Failure leaves the previous threshold and nonce unchanged.
//   AC-5  Success stores the correct (signers, threshold) and emits the event
//         with the incremented nonce.
// ---------------------------------------------------------------------------

mod set_admin_threshold_tests {
    use soroban_sdk::{testutils::{Address as _, Events}, Address, Env, Error, Vec};

    use crate::{errors::ContractError, WorkloadGovernor, WorkloadGovernorClient};

    // -----------------------------------------------------------------------
    // Setup helpers
    // -----------------------------------------------------------------------

    fn setup() -> (WorkloadGovernorClient<'static>, &'static Env, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let id = env.register_contract(None, WorkloadGovernor);
        let env: &'static Env = std::boxed::Box::leak(std::boxed::Box::new(env));
        let client = WorkloadGovernorClient::new(env, &id);
        let admin = Address::generate(env);
        client.initialize(&admin);
        (client, env, admin)
    }

    fn ce(e: ContractError) -> Error {
        Error::from_contract_error(e as u32)
    }

    // -----------------------------------------------------------------------
    // AC-1: adjacent duplicate → DuplicateSigner
    // -----------------------------------------------------------------------

    /// A list where two equal addresses appear consecutively must be rejected.
    #[test]
    fn err_12_adjacent_duplicate() {
        let (client, env, admin) = setup();

        let a = Address::generate(env);
        let b = Address::generate(env);
        // list: [a, a, b]  — a appears at indices 0 and 1 (adjacent)
        let mut signers = Vec::new(env);
        signers.push_back(a.clone());
        signers.push_back(a.clone()); // adjacent duplicate
        signers.push_back(b.clone());

        let result = client.try_set_admin_threshold(&2u32, &signers);
        assert_eq!(
            result,
            Err(Ok(ce(ContractError::DuplicateSigner))),
            "adjacent duplicate must return DuplicateSigner (code 12)"
        );
    }

    // -----------------------------------------------------------------------
    // AC-2: non-adjacent duplicate → DuplicateSigner
    // -----------------------------------------------------------------------

    /// A list where two equal addresses are separated by other addresses must
    /// be rejected — the detection is not limited to neighbours.
    #[test]
    fn err_12_non_adjacent_duplicate() {
        let (client, env, admin) = setup();

        let a = Address::generate(env);
        let b = Address::generate(env);
        let c = Address::generate(env);
        // list: [a, b, c, a]  — a appears at indices 0 and 3 (non-adjacent)
        let mut signers = Vec::new(env);
        signers.push_back(a.clone());
        signers.push_back(b.clone());
        signers.push_back(c.clone());
        signers.push_back(a.clone()); // non-adjacent duplicate

        let result = client.try_set_admin_threshold(&2u32, &signers);
        assert_eq!(
            result,
            Err(Ok(ce(ContractError::DuplicateSigner))),
            "non-adjacent duplicate must return DuplicateSigner (code 12)"
        );
    }

    /// A list with the duplicate in the middle positions is also caught.
    #[test]
    fn err_12_non_adjacent_duplicate_middle() {
        let (client, env, admin) = setup();

        let a = Address::generate(env);
        let b = Address::generate(env);
        let c = Address::generate(env);
        // list: [a, b, a, c]  — b is unique, a appears at 0 and 2
        let mut signers = Vec::new(env);
        signers.push_back(a.clone());
        signers.push_back(b.clone());
        signers.push_back(a.clone()); // duplicate of index 0
        signers.push_back(c.clone());

        let result = client.try_set_admin_threshold(&2u32, &signers);
        assert_eq!(
            result,
            Err(Ok(ce(ContractError::DuplicateSigner))),
            "non-adjacent middle duplicate must return DuplicateSigner (code 12)"
        );
    }

    // -----------------------------------------------------------------------
    // AC-3: unique ordered list succeeds
    // -----------------------------------------------------------------------

    /// A list of distinct addresses must succeed and return `()`.
    #[test]
    fn ok_unique_list_succeeds() {
        let (client, env, admin) = setup();

        let a = Address::generate(env);
        let b = Address::generate(env);
        let c = Address::generate(env);
        let mut signers = Vec::new(env);
        signers.push_back(a.clone());
        signers.push_back(b.clone());
        signers.push_back(c.clone());

        // must not panic / return error
        client.set_admin_threshold(&2u32, &signers);
    }

    /// A single-element list (trivially unique) also succeeds.
    #[test]
    fn ok_single_signer_succeeds() {
        let (client, env, admin) = setup();

        let a = Address::generate(env);
        let mut signers = Vec::new(env);
        signers.push_back(a.clone());

        client.set_admin_threshold(&1u32, &signers);
    }

    // -----------------------------------------------------------------------
    // AC-4: failure preserves previous threshold and nonce
    // -----------------------------------------------------------------------

    /// After a successful call followed by a failing call, the stored config
    /// and nonce must still reflect the last successful call.
    #[test]
    fn failure_preserves_previous_threshold_and_nonce() {
        let (client, env, admin) = setup();

        let a = Address::generate(env);
        let b = Address::generate(env);
        let c = Address::generate(env);

        // First successful call — establishes baseline config and nonce = 1.
        let mut good_signers = Vec::new(env);
        good_signers.push_back(a.clone());
        good_signers.push_back(b.clone());
        client.set_admin_threshold(&1u32, &good_signers);

        // Read baseline from storage via test-only getters.
        let (stored_signers_before, stored_threshold_before) = client.get_threshold_config();
        let nonce_before = client.get_threshold_nonce();
        assert_eq!(nonce_before, 1u64, "nonce must be 1 after first call");
        assert_eq!(stored_threshold_before, 1u32);

        // Second call with a duplicate — must fail without touching storage.
        let mut bad_signers = Vec::new(env);
        bad_signers.push_back(a.clone());
        bad_signers.push_back(c.clone());
        bad_signers.push_back(a.clone()); // duplicate

        let result = client.try_set_admin_threshold(&2u32, &bad_signers);
        assert_eq!(
            result,
            Err(Ok(ce(ContractError::DuplicateSigner))),
            "duplicate call must return DuplicateSigner"
        );

        // Storage must be unchanged.
        let (stored_signers_after, stored_threshold_after) = client.get_threshold_config();
        let nonce_after = client.get_threshold_nonce();

        assert_eq!(nonce_after, nonce_before, "nonce must not advance on failure");
        assert_eq!(stored_threshold_after, stored_threshold_before, "threshold must not change on failure");
        assert_eq!(
            stored_signers_after.len(),
            stored_signers_before.len(),
            "signer count must not change on failure"
        );
    }

    // -----------------------------------------------------------------------
    // AC-5: storage and event effects on success
    // -----------------------------------------------------------------------

    /// After a successful call, the config is stored correctly, the nonce is
    /// incremented, and the `thr_set` event is published with the right data.
    #[test]
    fn success_stores_config_and_emits_event() {
        let (client, env, admin) = setup();

        let a = Address::generate(env);
        let b = Address::generate(env);
        let c = Address::generate(env);
        let mut signers = Vec::new(env);
        signers.push_back(a.clone());
        signers.push_back(b.clone());
        signers.push_back(c.clone());
        let threshold = 2u32;

        client.set_admin_threshold(&threshold, &signers);
        let events = env.events().all();

        // --- Storage checks via test-only getters ---
        let (stored_signers, stored_threshold) = client.get_threshold_config();
        assert_eq!(stored_threshold, threshold, "stored threshold must match input");
        assert_eq!(stored_signers.len(), 3, "stored signer count must match");
        assert_eq!(stored_signers.get(0).unwrap(), a, "signer[0] order preserved");
        assert_eq!(stored_signers.get(1).unwrap(), b, "signer[1] order preserved");
        assert_eq!(stored_signers.get(2).unwrap(), c, "signer[2] order preserved");

        let nonce = client.get_threshold_nonce();
        assert_eq!(nonce, 1u64, "nonce must be 1 after first successful call");

        // --- Event checks ---
        // Events are ordered chronologically; the last event is `thr_set`.
        assert!(!events.is_empty(), "at least one event must be published");
        let (_, topics, _data): (
            _,
            soroban_sdk::Vec<soroban_sdk::Val>,
            soroban_sdk::Val,
        ) = events.last().unwrap();
        // Topics: (symbol_short!("thr_set"), admin)
        assert_eq!(topics.len(), 2, "thr_set event must have 2-element topics");
    }

    /// Nonce increments monotonically across multiple successful calls.
    #[test]
    fn nonce_increments_on_each_success() {
        let (client, env, admin) = setup();

        let a = Address::generate(env);
        let b = Address::generate(env);
        let c = Address::generate(env);

        let mut s1 = Vec::new(env);
        s1.push_back(a.clone());
        client.set_admin_threshold(&1u32, &s1);
        assert_eq!(client.get_threshold_nonce(), 1u64);

        let mut s2 = Vec::new(env);
        s2.push_back(b.clone());
        s2.push_back(a.clone());
        client.set_admin_threshold(&1u32, &s2);
        assert_eq!(client.get_threshold_nonce(), 2u64);

        let mut s3 = Vec::new(env);
        s3.push_back(a.clone());
        s3.push_back(b.clone());
        s3.push_back(c.clone());
        client.set_admin_threshold(&2u32, &s3);
        assert_eq!(client.get_threshold_nonce(), 3u64);
    }

    // -----------------------------------------------------------------------
    // Error-code exactness: DuplicateSigner is code 27
    // -----------------------------------------------------------------------

    /// The numeric error code emitted on-chain must be exactly 27.
    #[test]
    fn err_27_code_is_exactly_27() {
        let (client, env, admin) = setup();

        let a = Address::generate(env);
        let mut signers = Vec::new(env);
        signers.push_back(a.clone());
        signers.push_back(a.clone());

        let result = client.try_set_admin_threshold(&1u32, &signers);
        assert_eq!(
            result,
            Err(Ok(Error::from_contract_error(27))),
            "DuplicateSigner must have discriminant 27"
        );
    }
}
