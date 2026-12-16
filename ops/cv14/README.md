# Reviewed staging control bootstrap (disabled)

This is a read-only workflow template, not a deployment workflow. GitHub only
recognizes workflows under `.github/workflows`. Do not copy this workflow onto
the PR or default branch. GitHub's default-branch-only scheduled and dispatch
events are not assumed to work; the trigger is a push to the dedicated branch.

1. From an isolated reviewed control tree, seed `staging-control` with only
   this workflow (under `.github/workflows/cv14-staging-control.yml`) and the
   two reviewed read-only tools it uses. Do not allow PR checks to publish to it.
   Do not use a mutable PR ref or execute scripts from a candidate artifact.
2. Apply rules to this exact ref against unauthorized writes, force push and
   deletion. Review allowed automation/admin writers and bypass permissions.
   Verify protections independently; GitHub's ref flag alone is not a proof
   the rule captured all writers.
3. Set Environment `cv14-staging-control` to **Selected branches and tags**:
   exact branch `staging-control`, no tags, no wildcard or PR pattern. Verify
   there are no same-name repository/organization secrets or enable variables.
   Seed/first run is secretless. Keep auth disabled during installation.
4. After the above is verified, set the account ID and approved active deployment
   plus version pins as Environment variables; enter a single-Worker expiring API
   token only as the Environment Secret named in the template. Never output values,
   and don't paste them in a tracked file, job argument, ticket or chat. Toggle
   the readiness flag only after setup is confirmed. A carefully reviewed push
   to the dedicated branch while protected runs the two official GETs.
5. If the token check returns 401, do not try the same input again; check owner,
   expiry and exact account. If it returns 403, stop and record which endpoint
   rejected limited access. No token grants are expanded automatically.

Readiness cannot certify static uploads. The static-session API documents
Workers Scripts Write/Workers Admin, unlike the general Worker-scoped guidance.
`keep_assets` is for unchanged files and does not solve this release. No changes
to traffic are included. Before enabling a separate writer, verify capability
without broadening permissions, reconcile the current active and approved bridge
versions, and independently prove that updates cannot race. Cloudflare's public
deployment API does not document a CAS primitive for the currently active ID.
Never treat a local lock or GitHub concurrency alone as that guarantee.
