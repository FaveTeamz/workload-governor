# Global Applications and Organization Assignment Counts

The contract tracks two different kinds of work and exposes separate read-only
getters for them:

- `get_global_application_count(contributor)` returns the contributor's
  pending applications across all organizations. The fixed default cap is 15;
  an authorized governance proposal may configure a different effective cap.
- `get_org_assignment_count(contributor, org_id)` returns active assignments
  for that contributor in one organization. The default per-organization
  limit is 4.

An application is a request to work on an issue. An assignment is work that a
maintainer has granted. They are not interchangeable counters. Applying
increments the global pending count. Withdrawing decrements it. Assigning an
issue consumes its pending application and creates an active assignment in the
selected organization, so the global pending count falls while that org's
assignment count rises. Completing or revoking an assignment lowers only that
org's assignment count.

## Worked example across two organizations

Assume contributor `GCONTRIBUTOR…` starts with no pending applications or
assignments in organizations `alpha` and `beta`.

| Step | Action | Global pending applications | `alpha` assignments | `beta` assignments |
| --- | --- | ---: | ---: | ---: |
| 0 | Initial state | 0 | 0 | 0 |
| 1 | Apply to issue 11 in `alpha` | 1 | 0 | 0 |
| 2 | Apply to issue 27 in `beta` | 2 | 0 | 0 |
| 3 | Withdraw the application for issue 11 in `alpha` | 1 | 0 | 0 |
| 4 | A `beta` maintainer assigns issue 27 | 0 | 0 | 1 |
| 5 | Complete the `beta` assignment | 0 | 0 | 0 |

The global count never exceeds the default cap of 15 in this example, and the
`beta` assignment count never exceeds its default limit of 4. The limits apply
to different scopes: applications share one contributor-wide cap across
organizations, while assignments are limited independently for each
contributor/organization pair. An application in `alpha` does not occupy an
assignment slot in `alpha` until a maintainer assigns it.

## Contract getters

- [`get_global_application_count`](../src/lib.rs) reports pending applications
  across organizations.
- [`get_org_assignment_count`](../src/lib.rs) reports active assignments for
  the supplied organization.
- [`has_applied`](../src/lib.rs) and [`is_assigned`](../src/lib.rs) inspect the
  state of a particular contributor and issue.

Counts change only when the corresponding contract transition succeeds. A
failed, duplicate, or invalid application does not increment the pending
count. Use the getter for the relevant scope when checking capacity; do not add
an organization assignment count to the global application count as if they
were one total.
