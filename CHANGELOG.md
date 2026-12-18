# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Ledger-bounded voting to change the global application cap; voting and execution accept the proposal's deadline ledger inclusively (#1488).
- Added `/api/events` SSE replay from a stable `Last-Event-ID` cursor with a bounded 500-event range and full-refresh signaling for expired cursors (#1489).
- Bounded pending SSE writes to 100 events, pause polling under backpressure, resume on `drain`, and release timers/listeners on disconnect (#1490).
- Added a persistent schema-version query with legacy-v1 fallback and an admin migration that records v2 (#1483).
- Inline Rustdoc comments for every `pub fn` in the contract source (#68).
- `.env.example` files for backend and frontend packages (#70).
- This `CHANGELOG.md` and the release process documentation (#71).
- `docs/faq.md` with answers to 10+ contributor and maintainer questions (#69).
- `get_org_assignment_capacity` and `get_global_application_capacity` helper functions.
- `is_org_assignment_limit_reached` and `is_global_application_limit_reached` helper functions.

## [0.1.0] - 2026-06-24

### Added
- Initial WorkloadGovernor Soroban smart contract.
- Global application cap: max 15 pending applications per contributor.
- Per-org assignment cap: max 4 active assignments per contributor per organisation.
- `initialize`, `register_maintainer`, and `upgrade` admin functions.
- `apply_for_issue` and `withdraw_application` contributor functions.
- `assign_issue`, `complete_assignment`, and `revoke_assignment` maintainer functions.
- `extend_application_ttl` permissionless TTL refresh function.
- Read-only query functions: `get_global_application_count`, `get_org_assignment_count`,
  `has_applied`, `is_assigned`.
- Temporary storage for applications (wave-bounded TTL ~24 h).
- Persistent storage for admin, maintainers, and assignments.
- Full unit and property-based test suite.
- GitHub Actions CI workflow.
- Docker Compose setup for local development.
- AWS infrastructure (RDS, ECS, CloudWatch, Secrets Manager) Terraform definitions.

[Unreleased]: https://github.com/FaveTeamz/workload-governor/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/FaveTeamz/workload-governor/releases/tag/v0.1.0
