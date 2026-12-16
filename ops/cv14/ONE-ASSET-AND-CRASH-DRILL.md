# One staging asset and crash drill

The one-file check can send only the already publicly available operations.js
from independently reviewed source 0cb4839, exactly 38,937 bytes, SHA-256
18db475779b94fd198f461941b3cd6fcbb791865479f6345c5893d8c4bc00e53. It locally
matches the approved staged file and uses a fixed single-hash manifest. It
compares the independently pinned active deployment and the ordered version
inventory before and after. Never reuse this job for a different file.
If the provider does not request the bytes, report deduplication, not an upload.
No version POST, deployment, route change, JWT output or automatic retry is
available to that check. The authorized run, #2 attempt and exact protected
workflow SHA must be armed independently after its non-mutating bootstrap.
Read-only reconciliation is the only allowed response to an uncertain outcome.

Run `node --test tests/nightly-stage-resume-process.cjs` for the crash drill.
A real child process is killed after it acknowledges durable intent. A new
process uses a separately held witness. It confirms that safe reads resume
within their remaining budget, an ambiguous fixture write is not repeated,
and a replaced/truncated journal cannot silently roll back intent. The
Cloudflare side effect is a local stub; this is not a live deployment
interruption, cross-host durability proof, or exclusive Cloudflare writer
guarantee. Do not deliberately interrupt an actual provider write to test it.

A live DB pairing cannot rely on display names: labels are not unique. Use
separately approved real test UUIDs and an independently bound exact match ID
with a bounded read-only scope; historical UI evidence is not fresh DB evidence.
