# Contributing

Keep changes focused, preserve repository ownership boundaries, and never commit
credentials, local environments, runtime data or generated build directories.

## Local validation and releases

Run all applicable checks locally before committing or merging. GitHub Actions
is manual-only: pushes, PRs, merges, tags and schedules do not trigger jobs.
Use **Actions → select workflow → Run workflow** only when deliberately requested.
Manual GitHub-hosted runs still consume the account's minutes and storage.

Before a new version release, a GitHub CI run on the exact release revision is
recommended as an additional independent check. Verify every advertised native
platform and the actual artifacts before distribution; local Linux/WSL checks
do not certify Windows or macOS. Keep missing checks explicit. A green hosted
workflow does not replace real compatibility or installer evidence.

### Mandatory staging preview before tagging or pushing to `main`

**Do not tag a release or push to `main` until you have built and visually
verified the real staging Desktop app locally** (never rely on mock pages or a
browser tab without Tauri/terminal support):

~~~sh
bun run preview:staging              # Windows WebView2 on WSL; Linux GTK on Linux
bun run preview:staging -- --windows # Explicit Windows native preview from WSL
bun run preview:staging -- --linux   # Explicit Linux GTK preview
bun run preview:staging -- --build   # Local portable/installer bundle
~~~

This launches the real native Tauri Desktop app against the sibling
`../nubols-frontend` UI and `../nubols-agent/nubols` runtime
(`NUBOLS_DESKTOP_RUNTIME`). In the app window, open the **Terminal** panel,
switch chats, inspect diffs/tooltips, and run a real turn before creating a
version tag or pushing to `main`.

Install the pinned Bun/Rust tools and platform SDKs, then run from the repository
root:

~~~sh
bun install --frozen-lockfile
bun test
bun run lint --max-warnings 0
bun run build
bun scripts/verify-release.ts
cargo test --manifest-path src-tauri/Cargo.toml
~~~

Verify `vendor/SHA256SUMS` and run a local secret-history scan before sharing.
For runtime-supervision changes, also run the ignored bundled-runtime lifecycle
test with `NUBOLS_DESKTOP_TEST_RUNTIME` pointing to the verified Agent artifact.

Before distributing installers, validate every platform they advertise. For
Linux, run the [unified release pipeline](docs/linux-pipeline.md), including
the candidate/package checks in [the Linux release gate](docs/linux-release.md).
Build installers deliberately with `bun run desktop:build` on Windows or
`bun run desktop:build:linux` on Linux. These expensive packaging builds are not
required for a documentation-only change.

The manual **Windows Desktop artifacts** workflow produces Windows host test
installers using the pinned Linux runtime through WSL. It does not certify a
native Windows Agent. **Linux release qualification** wraps the same local
Python entry point on an explicitly configured release runner. Neither workflow
publishes a release automatically; creating or pushing a tag starts no jobs.

## UI review

With `../nubols-frontend` checked out, open the native Desktop inspector:

~~~sh
NUBOLS_INSPECT_RAW_UI=1 bun run desktop:dev:ui
~~~

In the Desktop window, click **Inspect raw controls** and hover to see file
and line. The inspector covers both the Tauri host and shared UI source.

Use **Highlight raw controls** to outline all mounted raw controls in red.
The blue hover inspector can be used independently to read source locations.
