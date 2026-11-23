---
name: private-audit-handling
description: Keep private security, privacy, infrastructure, and billing audit findings out of Git and publication surfaces when auditing a repository or preparing it for open source.
---

# Private audit handling

Separate private findings from source changes. A request to audit, harden, commit, push, or prepare a repository for open source does not authorize publishing its private audit report.

- Keep detailed findings, exploit walkthroughs, account observations, infrastructure inventories, billing settings, personal records, and raw diagnostic output outside every Git working tree. Use an owner-only local directory and files (0700/0600), and provide the user a local file link. Do not put these details in agent instructions either.
- Treat every branch, tag, commit message, PR title/body/comment, issue, CI log/artifact, release asset, and preview deployment as potentially public. A repository being private today is not permission to store private findings there.
- Commit the requested fixes, regression tests using synthetic data, and general documentation needed to understand the code. Keep shipped material free of private operational observations and report excerpts. Do not remove useful source or architecture documentation merely because it describes authentication.
- Before staging, inspect file paths and the complete intended diff; stage explicit paths. Before pushing, inspect every outgoing commit, including intermediate commits and messages. Scan for credentials AND private prose: secret scanners do not identify all sensitive findings. Inspect PR text and attachments separately.
- If the user explicitly asks to publish a report, prepare the exact sanitized artifact privately first and confirm authorization covers that content and destination. Existing authorization for that exact artifact suffices; do not add approval steps for ordinary code changes.
- If private material was committed or pushed, stop propagating it. Preserve needed work privately, identify affected refs and hosting surfaces, and explain exposure accurately. A deleting commit, closed PR, or deleted branch is not historical erasure. Do not force-push, rewrite unrelated history, or delete others' work. Follow the user's history constraints and report any host-managed references or cached copies that remain.
- Before changing visibility, examine all branches/tags/history, open and closed PRs/comments, CI logs/artifacts, releases, and previews. Do not certify a repository as safe to publish from a clean default-branch tree alone. If historical material cannot be purged, prepare a clean source snapshot for a separate public repository while retaining the existing repository privately; do not publish without authorization.
