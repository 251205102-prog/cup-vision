# Staging asset-session check and safe recovery

The inactive `cv14-asset-session.yml` template is for one run on the independently
reviewed and protected control branch, after the operator verifies the exact
Worker scope and the runner's source. The first push must be dormant. To arm
one run, bind its workflow commit SHA, run ID and subsequent attempt to the
protected Environment alongside an independently attested deployment
fingerprint, and enable its flag only on the manually armed attempt. Do not
manually re-run the probe a second time, and reset the flag after the result.
The read-only readiness job can optionally encrypt the fingerprint to a pinned
recipient RSA key with OAEP-SHA256; pin the recipient key independently and
verify the trusted run/commit before opening the encrypted result. Neither
IDs, fingerprint nor recipient private key belong in Actions logs. This calls a fixed real API endpoint and
may create a temporary upload session. The fixed asset manifest carries only
reviewed asset metadata. It does not transfer any bytes, use the session token,
create any version, change traffic, or authorize a later operation. A success
therefore means only that the configured credential could start an asset
session, not that a full deploy will succeed. Never retry this POST when the
response or subsequent baseline read is uncertain. Cloudflare's API docs list
[broader token permissions for this endpoint](https://developers.cloudflare.com/api/workers/assets/upload/methods/create-session/);
stop on a 403, do not broaden the credential.

The local restart journal publishes each new record without overwriting another
writer's revision. Keep it on an independently provisioned private, durable
volume, with a separately stored trusted last-revision witness and fresh Cloudflare
reconciliation. Without that witness a truncated tail or replaced disk snapshot
can look valid, and a single host's atomic writes cannot exclude other Cloudflare
writers. A GitHub runner filesystem, CI artifact or job concurrency is not a
durable exclusive lock. Do not activate write or rollback automation with those
alone. A recovered rollback is not a released candidate.

Expiry notification is separate from this one-shot POST. The date reminder is
a fallback based on the observed expiry at issuance. The read-only verifier uses
actual provider metadata and reports only a categorical state. No metadata or
fixture proves that writes are authorized. No expiry check invokes a write.

During the probe, the authenticated API must also return a bounded, complete
version inventory before and after the POST. Only the ordered cryptographic
digest is held in memory and compared. A different or unreadable inventory is
a hard stop. The legacy documented list route is used only for this comparison;
its failure must not trigger credentials with broader permissions.
