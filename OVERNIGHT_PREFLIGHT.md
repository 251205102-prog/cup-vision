# Overnight staging: Phase 1 only

Run `node --test tests/overnight-preflight.cjs`. The existing CV9 CI glob runs the
same cases in its isolated test step. The fixtures are fake. No credentials,
live API calls, deployment, database changes, retries or automatic rollback.

The pure helper compares independently approved pins against authenticated
observations and rehashes the exact archive bytes. See the test for field names.
Only the literal result `PREFLIGHT_ONLY` means the comparison passed. Every
other result, exception or missing observation means stop. Never branch on
truthiness. A matching hash alone does not prove provenance or authorize release.

## Before any future automation

- Review the controller separately on the protected default branch. Restrict
  the staging environment to that ref. Enforce independently reviewed release
  pins; a per-run human approval is not a substitute for that gate and would
  prevent unattended operation. Do not give mutable PR workflows credentials
  or run PR code in a privileged job.
- Obtain the full approved PR head and SHA-256 independently. Use authenticated
  GitHub metadata to check the open same-repository PR, current head, expected
  trusted CI workflow identity and successful run for precisely that head.
  Bind the immutable artifact ID and provenance to that run; compare the digest
  of the archive itself, not a manifest supplied by the PR. Recheck before use.
- No credentials were provisioned or verified here. Without a separately
  authorized staging-only deployment identity, confirmed Access configuration
  (CV_ACCESS_TEAM, CV_ACCESS_AUD, CV_ACCESS_EMAILS) and required staging secrets,
  stop. Do not supply secrets to this helper. Never fall back to production.
- Report only the observed numeric HTTP status classification. Neither 401 nor
  403 establishes which layer rejected the request or why. Never log response
  bodies, headers, tokens or cookies. Stop rather than weakening access policy.
