# Live action claims

The action runner takes an exclusive local claim for the stable action request ID
before creating its Started audit record. The claim lives in the current
user's private `~/.local/state/notion-operating-system/live-claims` directory.
Participating processes on the same host and user account share this directory.
The claim provides no coordination across hosts or accounts and cannot make
Notion and provider writes atomic.
Authorization and provider state can change after their final readbacks. The
GitHub issue update checks the fields it will overwrite immediately before the
PATCH, but a change can still race the write where the provider offers no
supported conditional write. Separate services cannot commit as one transaction.
Managed packet updates target the previously read section, and first insertion
appends content without replacing the page. Concurrent first insertions may
still produce duplicate packets. Inspect ambiguous markers before retrying.

A confirmed successful outcome releases the claim after the audit and request
updates complete. A provider call with an uncertain outcome, or an interruption
during outcome recording, leaves the claim held. A competing run stops. The
runner also checks recorded Started and unresolved live executions by request ID and by the exact payload key.

For recovery, inspect the exact audit record, provider outcome and current
request with the operator. Reconcile any uncertain external effect before an
operator explicitly removes the matching local claim. Never remove a claim
based solely on its age or a process ID. Preserve evidence and avoid replaying
an unresolved action. A host that does not share the claim directory requires
separate coordination before concurrent live use.

## Preview receipts

Run a fresh preview under the same OS account on the same host as the live
runner. Both preview commands save a digest in the private sibling directory
`preview-receipts` after confirming the successful audit and live-ready request.
A copied or edited Notion page alone cannot supply this evidence. Operators
and processes with access to the local account are trusted. A missing receipt,
including one from an older release, requires another dry run.

Starting a replacement audit invalidates the previous local receipt. The
runner consumes the receipt once at dispatch, including when the provider
subsequently rejects the request. After a rate limit, wait for the provider
to allow requests again. Reconcile any unresolved claim before a new preview.
Do not copy receipt files between hosts or restore an old receipt to retry.

Receipt updates use a short exclusive directory lock per request. A replacement
preview starts a new generation, so an older preview finishing late cannot
restore its receipt. An interrupted update can leave a lock directory. Confirm
the owner has stopped and reconcile the associated request and audits before
removing a stale lock. Generate a new preview after recovery.
