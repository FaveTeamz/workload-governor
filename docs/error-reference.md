# Contract Error Reference

This page maps the active `ContractError` discriminants in [`src/errors.rs`](../src/errors.rs) to the operation that can return them and a safe next step. The numeric code is part of the contract interface; keep client mappings aligned with the enum.

## Signer and authorization errors

| Code | Variant | Typical context | User-facing explanation | Next action |
|---:|---|---|---|---|
| 3 | `UnauthorizedAdmin` | Admin-only operation | The configured admin did not authorize this operation. | Check the configured admin and signer set; do not retry with the same signer. |
| 4 | `UnauthorizedMaintainer` | Maintainer operation scoped to an org | This address is not a maintainer for the selected org. | Select the correct org or ask its admin to register the address. |
| 5 | `UnauthorizedContributor` | Contributor-authorized operation | The contributor address did not authorize the operation. | Confirm the wallet/account and sign the requested invocation. |
| 14 | `InvalidThreshold` | Configure admin multisig | The required signer threshold is outside the configured signer count. | Choose a threshold from 1 through the number of registered signers. |
| 20 | `StaleAdminNonce` | Admin action using an expected nonce | The authorization was prepared against an older admin nonce. | Refresh the on-chain nonce and collect fresh signatures. |

## Workload and input errors

| Code | Variant | Typical context | User-facing explanation | Next action |
|---:|---|---|---|---|
| 6 | `GlobalApplicationLimitReached` | Apply for an issue | The contributor has reached the global pending-application cap. | Withdraw or resolve a pending application, then retry. |
| 7 | `OrgAssignmentLimitReached` | Assign an issue | The contributor has reached the active-assignment limit for this org. | Complete or revoke an assignment before assigning another. |
| 8 | `DuplicateApplication` | Apply for an issue | This contributor already has an application for the same issue and org. | Check the existing application instead of submitting it again. |
| 11 | `AlreadyAssigned` | Assign an issue | The issue already has an active assignment. | Refresh issue state and use the current assignee. |
| 13 | `InvalidIssueId` | Application or assignment operation | The issue ID is outside the supported range. | Supply a GitHub issue ID greater than zero and below `u32::MAX`. |
| 21 | `InvalidOrgId` | Operation with an org ID | The org ID must contain 2–32 characters. | Correct the org ID using its registered on-chain value. |
| 22 | `InvalidApplicationTtl` | Admin TTL configuration | The threshold and target do not form a supported TTL configuration. | Use nonzero values with threshold ≤ target ≤ 535,000 ledgers. |

## Lifecycle and governance errors

| Code | Variant | Typical context | User-facing explanation | Next action |
|---:|---|---|---|---|
| 1 | `AlreadyInitialized` | `initialize` | The contract is already initialized. | Use the existing deployment; initialization cannot be repeated. |
| 2 | `NotInitialized` | State-changing call | The contract has not been initialized. | Confirm the deployment and initialize it through its deployment procedure. |
| 9 | `ApplicationNotFound` | Withdraw, assign, or extend application TTL | No active pending application matches this contributor, org, and issue. | Query `has_applied`; if false and still relevant, submit the application again. |
| 10 | `AssignmentNotFound` | Complete or revoke assignment | No active assignment matches this contributor, org, and issue. | Refresh assignment state and confirm the three identifiers. |
| 12 | `MigrationAlreadyDone` | Storage migration | This migration has already been applied. | Do not retry; inspect the migration version and deployment record. |
| 15 | `ProposalNotFound` | Governance vote or execution | The proposal ID is unknown or its temporary-storage record has expired. | Refresh the proposal list and use a currently available ID. |
| 16 | `ProposalExpired` | Governance vote or execution | The proposal passed its voting deadline. | Create a new proposal if the change is still needed. |
| 17 | `AlreadyVoted` | Governance vote | This maintainer has already voted on this proposal. | Read the current tally; votes cannot be submitted twice. |
| 18 | `QuorumNotMet` | Execute governance proposal | The proposal has fewer than three votes. | Wait for additional eligible maintainers to vote before executing. |
| 19 | `InsufficientApproval` | Execute governance proposal | Yes votes are not greater than half of all votes. | Treat the proposal as rejected; create a new proposal if needed. |
| 23 | `ProposalAlreadyExecuted` | Governance vote | The proposal has already executed and no longer accepts votes. | Read its final snapshot; create a new proposal for another change. |

## Worked example: application TTL extension

`extend_application_ttl` validates the org and issue IDs, then checks for the pending application entry. If the entry is absent, `src/lib.rs` returns `ApplicationNotFound` (code 9) before attempting to extend storage. A client should explain that the application may have expired, been withdrawn, or already been assigned; query `has_applied` and `is_assigned`, then ask the contributor to reapply only if it is still appropriate.

## Unknown codes and retry policy

If a client receives a numeric contract error not listed here, show a generic message such as “The contract rejected this operation (code N). Refresh the state and contact support if it persists.” Preserve the numeric code and transaction hash for diagnostics. Do not automatically retry an unknown contract error: the call may be invalid or require new state, authorization, or user input.

Source of truth: [`src/errors.rs`](../src/errors.rs). Some host, RPC, wallet, and transport failures are not `ContractError` variants and do not have these numeric codes; report those separately.
