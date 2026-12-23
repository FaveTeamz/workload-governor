//! ContractError — typed numeric error codes for WorkloadGovernor.

use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ContractError {
    AlreadyInitialized            = 1,
    NotInitialized                = 2,
    UnauthorizedAdmin             = 3,
    UnauthorizedMaintainer        = 4,
    UnauthorizedContributor       = 5,
    GlobalApplicationLimitReached = 6,
    OrgAssignmentLimitReached     = 7,
    DuplicateApplication          = 8,
    ApplicationNotFound           = 9,
    AssignmentNotFound            = 10,
    AlreadyAssigned               = 11,

    // #602 — Storage migration
    /// `migrate_v1_to_v2` was already called; migration cannot run twice.
    MigrationAlreadyDone          = 12,

    // #601 — issue_id validation
    /// `issue_id` must be > 0 and < u32::MAX (GitHub IDs start at 1; u32::MAX is reserved).
    InvalidIssueId                = 13,

    // #603 — Multi-sig admin
    /// Threshold must be >= 1 and <= the number of signers.
    InvalidThreshold              = 14,

    // #600 — Governance proposals
    /// No proposal exists with the given proposal_id.
    ProposalNotFound              = 15,
    /// Proposal TTL has elapsed; it can no longer be voted on or executed.
    ProposalExpired               = 16,
    /// Caller has already voted on this proposal.
    AlreadyVoted                  = 17,
    /// Fewer than 3 orgs have voted; quorum is not met.
    QuorumNotMet                  = 18,
    /// Less than 50 % of votes are approvals; proposal is rejected.
    InsufficientApproval          = 19,

    // #828 SC-003 — Admin nonce / replay protection
    /// The provided expected_nonce does not match the current on-chain admin nonce.
    StaleAdminNonce               = 20,

    /// Organization IDs must contain between 2 and 32 characters.
    InvalidOrgId                  = 21,

    // #1007 — Application TTL configuration
    /// Application TTL values must be nonzero, within the platform cap, and threshold <= target.
    InvalidApplicationTtl         = 22,

    /// The proposal has already been executed and can no longer receive votes.
    ProposalAlreadyExecuted       = 23,

    // #1580 — Governance hardening
    /// The current ledger plus the governance voting duration exceeds `u32`.
    ProposalDeadlineOverflow      = 24,

    /// A second maintainer from the same organisation tried to vote on a proposal.
    OrganizationAlreadyVoted      = 25,

    // #1590 — Contract caps
    /// The requested global cap already matches the effective configured cap.
    RedundantCapProposal          = 26,

    // #1619 — Admin threshold: duplicate-signer guard
    /// The signer list passed to `set_admin_threshold` contains a duplicate address.
    DuplicateSigner               = 27,
    BatchSizeExceeded = 28,
}
