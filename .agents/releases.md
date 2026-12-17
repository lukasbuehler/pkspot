# Releases and deployment guide

Read this before release work, staging pushes, or any change that needs a
deploy step.

## Hosting

- All web hosting runs on Cloudflare Workers. Firebase Hosting and App Hosting
  are no longer used; Firebase still provides Firestore, Functions, Auth,
  Storage and App Check. A new web surface, such as an admin console, gets its
  own Worker.
- `development` deploys staging at `https://test.pkspot.app` on every push or
  merge. `main` deploys production at `https://pkspot.app` through Cloudflare
  Workers Builds.
- Never deploy, roll back or change the production Workers or their build
  settings by hand unless the user asks.

## Releases

- A release is the PR from `development` to `main`, merged with a merge commit
  (never squash or rebase), so both branches keep the same commits.
- A fix branched from `main` may ship in its own PR to `main`; afterwards merge
  `origin/main` back into `development`.
- Small fixes for an open release PR, such as review findings, may go on its
  head branch directly.
- Each release has a GitHub milestone. A PR merges into `development` only
  when its milestone is the next release.
- A request to deploy Functions, rules, extensions or other backend resources
  is separate from a web release. It never allows updating `main`.

## Before a release

- Merged code is not live state. Every production step a release depends on
  (flags, migrations, rebuilds, backfills, Storage lifecycle rules) runs and
  is checked live before release day, not on the evening of the release. Ask
  for the approvals these steps need early.
- About two days before the store submission, run a go-live review in a fresh
  context, read-only: CI, `npm run drift`, every unticked checklist item,
  signed-out reads of private collections, Storage lifecycle rules and the
  store text limits. Fix each finding or have the user accept it explicitly.
- The "Last Updated" dates of the Terms and the privacy policy and the date in
  `src/app/releases/release-notes.ts` are the web release day. The native
  builds bundle the same text, so set the dates before the store builds.
- The web may ship before the apps. The backend must already serve the old
  and the new clients.

## Store submissions

- Draft the store texts at the feature freeze, not on submission day.
- App Store texts never name other platforms or Google products (Google,
  Google Maps, Street View, Google Calendar, Android). Apple's precheck flags
  them and App Review may reject the version. Use generic words such as "your
  calendar app".
- Google Play release notes allow 500 characters per language;
  `src/release-version-alignment.spec.ts` checks the current build's notes.
- Run fastlane with `LC_ALL=en_US.UTF-8 LANG=en_US.UTF-8`, or deliver fails
  on non-ASCII metadata. `fastlane android changelogs` needs a saved release
  with that version code on the track.
- Submit iOS with manual release and turn on managed publishing in the Play
  Console before sending a release for review. An approval then waits for the
  publish click, so each platform goes live on its planned day.
- A significant change for Google Play Age Signals is filed on the Play
  Console's Age signals page, separately from the release. Its description is
  shown to parents word for word: at most 200 characters per language, in
  `<en-US>…</en-US>` blocks. The effective date must be more than two days
  ahead, because Play prompts parents two days before it. File it at least
  three days before the planned Android publish, and publish on or after the
  effective date.

## Live checks

- `npm run drift` compares the live backend with the repo, read-only: rules,
  indexes, Functions (missing, extra, or changed since their deploy), the
  secrets Functions declare, and Worker secret names between staging and
  production. It needs `gcloud` and `wrangler` signed in. Run it before and
  after backend deploys and before a release PR; a known, intended difference
  goes into its expected list with a reason.
- `npm run smoke` (or `-- --target staging`) requests a dozen live pages and
  endpoints without writing anything. Run it from your own machine, about ten
  minutes after a push to `main` or `development` (Workers Builds needs that
  long to deploy), and from the branch that is deployed to the target. It
  cannot run on GitHub: the firewall challenges requests from datacenters,
  which GitHub's runners are, and answers them with status 403. The uptime
  monitor covers the daily "is it up" check.

## Deployment checklists

- `DEPLOYMENT_TASKS.md` is the index and the reusable release procedure. Each
  pending task lives in one checklist under `docs/deployment/` (git-ignored,
  maintainer-only). Review them before release work and mention open items in
  the handoff.
- A change that needs a deploy step (indexes, Typesense schemas, Functions or
  rules, migrations, backfills, sitemaps, cleanup, external checks) updates its
  owning checklist while the change is made: order, exact commands, success
  checks, and when compatibility code may go. The checklists are local to the
  maintainer's checkout, so the PR does not carry them; say in the PR and the
  handoff which checklist was updated.
- Keep the reusable procedure in `DEPLOYMENT_TASKS.md` in line with the real
  scripts and infrastructure. One-off work belongs in a checklist.
- A checklist entry is not permission to deploy. Only remove an item after the
  action ran and its success check passed; rewrite partly done items to what
  remains, and drop empty sections. The merged PRs and the deploy history
  are the record.
