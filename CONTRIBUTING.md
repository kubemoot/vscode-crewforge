# Contributing to CrewForge

How to contribute, report a problem, and reach the maintainers is documented once for all
Kubemoot repositories, in the
[Community section of kubemoot.org](https://kubemoot.org/docs/community/). To build, test,
and run CrewForge from source, see the next section.

## Build, test, and run

```bash
npm install
npm test            # vitest
npm run test:coverage  # the same, failing below the coverage thresholds CI enforces
npm run lint
npm run typecheck
npm run package     # builds dist/ and crewforge-<version>.vsix
```

Before you push, run `npm run lint`, `npm run typecheck`, and `npm run test:coverage`.
SonarQube judges the code, and `npm run lint` runs the same TypeScript rules on `src/`
first: the `eslint-plugin-sonarjs` rules of the Sonar way profile, plus the
typescript-eslint and unicorn rules Sonar runs under its own keys (see
`eslint.config.mjs`). A finding there is very likely one SonarQube would report after
the push; the server stays the authority.

The manifest parser has property tests (`test/manifestProperties.test.ts`, fast-check): generated
manifests survive a write and a read in both YAML writings, a stream keeps every document in order,
and arbitrary or half-typed text either parses to well-formed manifests or fails with a YAML error,
never another exception. They run with `npm test`; fast-check prints the shrunk input and a seed
when a property fails, and a failing input becomes a fixed example test beside the fix.

With this repository open in VS Code, F5 starts a second VS Code window (the Extension
Development Host) running your local build.

The tests replay discussion streams recorded from a live crew (`test/fixtures/*.sse`).
The VS Code glue runs against a small fake of the `vscode` module (`test/vscodeFake.ts`)
and a local stand-in for the Kubernetes API (`test/fakeApiServer.ts`); the chat page's
script runs in jsdom against the page the panel generates.
To record a new stream:

```bash
P=/api/v1/namespaces/<ns>/services/moot-door:80/proxy/api/v1/discussions/<crew>
ID=$(kubectl create --raw $P -f <(printf '{"message":"<question>","conversationId":""}') | jq -r .conversationId)
kubectl get --raw $P/$ID/stream > test/fixtures/<name>.sse
```

Versions come from git tags; `package.json` keeps `0.0.0` and the workflows set the
version when they package. Every push to `main` tags a release candidate
`vX.Y.Z-rc.N` (the conventional commits since the last release decide `X.Y.Z`) and
packages its `.vsix` as a workflow artifact, publishing nothing. A maintainer publishes a
tested candidate with the **Publish Release** workflow, which tags `vX.Y.Z` and writes
the GitHub Release with the `.vsix`, its Sigstore signature, and its build provenance
attached, and, only when asked, publishes the same `.vsix` to the VS Code Marketplace
and Open VSX (see the sections below).

## Verify before you push

`npm run verify` runs what CI's short gate runs: the brand-copy check, the pinned CRD schema check, the staging script
tests, typecheck, lint and the unit tests with coverage thresholds (run `npm ci` once first). A pre-push hook runs it
for you; enable it once per clone with `pre-commit install --hook-type pre-push` (install
[pre-commit](https://pre-commit.com) with `pipx install pre-commit`). CI stays the authority.

The `no-silent-removal` check fails a pull request that removes a test, or a contribution listed in
`scripts/surface-inventory.txt` (a command, view, setting, menu entry and so on), without a recorded decision;
regenerate the inventory with `bash scripts/surface-inventory.sh > scripts/surface-inventory.txt` in the same pull
request. To remove one on purpose, say so in a commit: a `feat!:` subject, a `BREAKING CHANGE:` line, or a
`Removes:` line naming it.

## Release notes

Release notes list only user-facing commits (breaking, `feat`, `fix`, `perf`). Add the trailer `Release-Notes: keep` to a commit of another kind that users should read about; see the release-actions README.

## Sign your commits

Every commit carries a Developer Certificate of Origin sign-off. Add it with
`git commit -s`; the DCO check on each pull request enforces it. There is no CLA.

## Integration tests

`npm run test:integration` packages the extension and runs it in a real VS Code against a
local fake Kubernetes API server. It needs no cluster. On a machine without a display, run
it as `xvfb-run -a npm run test:integration`.

## Documentation screenshots

The screenshots on kubemoot.org are generated, not drawn, so they can be regenerated
after a UI change:

```bash
npm run screenshots -- --out <directory>
```

The script (`scripts/screenshots/`) scaffolds a crew with `kubectl kmoot create --chart` into a
throwaway workspace, fakes a cluster that has it deployed with a fitness run in progress,
starts a real VS Code with the extension against a local fake API server, and captures
each view through VS Code's debugging port at a fixed 1400 x 900 size in the light theme.
No real cluster, host name, or person appears in a picture. It needs a `kubectl kmoot` whose
`create` takes `--chart` (see the kmoot releases), `helm`, `git`, and a display (WSLg, or
`xvfb-run -a`). If `pngquant` is installed,
it shrinks each file.

To change what a screenshot shows, edit `scripts/screenshots/suite.ts` (the steps) or
`scripts/screenshots/run.ts` (the fake cluster, workspace, and settings). Copy the
resulting PNG files into the `kubemoot-docs` repository, in
`content/en/docs/ecosystem/crewforge/`. The README's `docs/screenshots/chat-answer.png` is a copy
of the `chat-answer.png` the script produces.

## Signed releases

Every GitHub Release carries, next to `crewforge-<version>.vsix`:

- `crewforge-<version>.vsix.sigstore.json`, a keyless Sigstore signature: the **sign**
  job of Publish Release signs with a short-lived certificate Sigstore issues to the
  workflow's GitHub OIDC identity, so no signing key is stored anywhere, and the
  signature is recorded in Sigstore's public transparency log.
- `crewforge-<version>.intoto.jsonl`, the SLSA build provenance from `actions/attest`
  (also listed under the repository's attestations), naming the workflow run and commit
  that built the `.vsix`.

The release job creates the release with all three files in one call, since GitHub's
immutable releases lock the assets once a release is published, and the publish job
sends the registries that same `.vsix`. A dry run signs and verifies its `.vsix` too;
only a real release attests. To verify a download from the GitHub Release with
[cosign](https://docs.sigstore.dev/cosign/system_config/installation/) or the GitHub CLI:

```bash
cosign verify-blob crewforge-<version>.vsix \
  --bundle crewforge-<version>.vsix.sigstore.json \
  --certificate-identity https://github.com/kubemoot/vscode-crewforge/.github/workflows/publish-release.yaml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

gh attestation verify crewforge-<version>.vsix --repo kubemoot/vscode-crewforge \
  --signer-workflow kubemoot/vscode-crewforge/.github/workflows/publish-release.yaml
```

## Publishing to the VS Code Marketplace and Open VSX

This section is for maintainers. **Publish Release** publishes to both registries only
when it is not a dry run and `publish_marketplaces` is checked. It publishes the `.vsix`
the GitHub Release carries, with the `@vscode/vsce` and `ovsx` versions locked in
`package-lock.json`. With `pre_release`, that `.vsix` is packaged as a pre-release and
both registries list it as one. The workflow checks the credentials below before it
tags anything and stops if one is missing; a dry run with `publish_marketplaces` checks
them without publishing. `--skip-duplicate` makes a re-run of the publish job safe after
one registry already took the version.

### Publishing a version that is already released

A version released with `publish_marketplaces` off is not on the registries, and
Publish Release refuses to plan a version that is already released. The
`registries_only` input publishes that release's `.vsix` to both registries without
releasing, tagging, or signing anything. `rc_tag` names the final tag (`v0.19.0`) or a
candidate whose final exists (`v0.19.0-rc.2` maps to `v0.19.0`); `latest` and a version
without a GitHub Release are refused. The `locate` job checks that the release is not a
draft and carries exactly one `.vsix` whose `package.json` version matches the tag, then
the same `publish` job runs (environment `marketplace`, same credentials,
`--skip-duplicate`, same `pre_release` handling). Run the dry run first; it checks the
release and the credentials and publishes nothing:

```bash
gh workflow run publish-release.yaml -R kubemoot/vscode-crewforge -f rc_tag=v0.19.0 -f registries_only=true -f dry_run=true
gh workflow run publish-release.yaml -R kubemoot/vscode-crewforge -f rc_tag=v0.19.0 -f registries_only=true -f dry_run=false
```

One-time setup, done once by a maintainer from their own browser and terminal. A token
is never pasted into a chat, an issue, or a file.

### The `marketplace` environment

The publish job runs in the GitHub environment `marketplace`. Restrict it to `main` and
require a maintainer's approval, so no run reaches the registry credentials unseen. The
kubemoot organization declares this environment, and the Entra app below, in its
infrastructure code; without that, create the environment with:

```bash
me=$(gh api user --jq .id)
gh api -X PUT repos/kubemoot/vscode-crewforge/environments/marketplace --input - <<JSON
{"reviewers": [{"type": "User", "id": ${me}}],
 "deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}
JSON
gh api -X POST repos/kubemoot/vscode-crewforge/environments/marketplace/deployment-branch-policies \
  -f name=main -f type=branch
```

### VS Code Marketplace

1. Sign in at <https://marketplace.visualstudio.com/manage> with the Microsoft account
   that will own the publisher, and choose **Create publisher**: ID `kubemoot` (it
   cannot change later; the extension ID is `kubemoot.crewforge`), name `Kubemoot`.
2. Give the workflow a credential, one of:
   - **Microsoft Entra (lasting).** In a Microsoft Entra directory you own, register an
     app (no Azure subscription is needed for an app registration; a personal Microsoft
     account gets its own directory through the Azure free sign-up). Under **Federated
     credentials**, add one with issuer `https://token.actions.githubusercontent.com`,
     audience `api://AzureADTokenExchange`, and the subject GitHub actually issues. This
     repository uses GitHub's immutable subject, which names the org and repository by
     numeric ID as well as by name:
     `repo:kubemoot@<org id>/vscode-crewforge@<repo id>:environment:marketplace`
     (`gh api repos/kubemoot/vscode-crewforge/actions/oidc/customization/sub` shows the
     prefix). The portal's **GitHub Actions** template builds the name-only subject,
     which does not match. Set the app's IDs as secrets:

     ```bash
     gh secret set AZURE_CLIENT_ID -R kubemoot/vscode-crewforge   # the app's client ID
     gh secret set AZURE_TENANT_ID -R kubemoot/vscode-crewforge   # the directory's tenant ID
     ```

     The first publishing run prints the identity's Marketplace member ID in **Show the
     identity's Marketplace member ID**, then fails at the publish. On the publisher's
     **Members** page, add that ID with the **Creator** role (publishing a new extension
     needs it; once the extension exists, **Contributor** is enough for updates), and
     re-run the job.
   - **Personal access token (until 2026-12-01).** Azure DevOps retires global personal
     access tokens on 2026-12-01, and the Marketplace accepts only a global one, so this
     works until then. In any Azure DevOps organization, create a token with
     **Organization: All accessible organizations**, **Scopes: Custom defined,
     Marketplace: Manage** (nothing else), and the shortest expiry that covers the
     release. Then:

     ```bash
     gh secret set VSCE_PAT -R kubemoot/vscode-crewforge
     ```

     When both are set, the workflow uses Entra.
3. Domain verification comes later: the Marketplace verifies a publisher's domain
   (`kubemoot.org`, by a DNS TXT record from the publisher's **Details** page) only once
   the publisher has had an extension listed for six months.

### Open VSX

1. Create an Eclipse Foundation account at <https://accounts.eclipse.org>, with the
   GitHub user name of the maintainer who publishes.
2. Sign in at <https://open-vsx.org> with that GitHub account, link the Eclipse account
   in **Settings**, and sign the **Open VSX Publisher Agreement** there.
3. In **Settings, Access Tokens**, create a token named for this workflow. From your own
   terminal, in this repository (paste the token at the silent prompt, then Enter):

   ```bash
   read -rs OVSX_PAT && export OVSX_PAT
   npx --no-install ovsx create-namespace kubemoot
   printf %s "$OVSX_PAT" | gh secret set OVSX_PAT -R kubemoot/vscode-crewforge
   unset OVSX_PAT
   ```

4. After the first run with `publish_marketplaces` has published a version (Open
   VSX requires one before a trusted publisher can be registered), switch to
   [Trusted Publishing](https://github.com/eclipse-openvsx/openvsx/wiki/Trusted-Publishing),
   so no long-lived Open VSX token is stored: on open-vsx.org, **Settings, Trusted
   Publishers**, add organization `kubemoot`, repository `vscode-crewforge`, workflow
   `publish-release.yaml`, environment `marketplace`. Then delete the token and its
   secret (`gh secret delete OVSX_PAT -R kubemoot/vscode-crewforge`); the workflow uses
   Trusted Publishing whenever `OVSX_PAT` is absent.
5. Optionally, ask for the namespace to be verified (the extension then shows as from a
   verified publisher) by opening an issue in
   [EclipseFdn/open-vsx.org](https://github.com/EclipseFdn/open-vsx.org/issues) under
   the namespace access process.

### Versions and the pre-release channel

Both registries accept only `major.minor.patch` versions, and a pre-release and a
release never share a version. The release tags are already of that form, and every
release has a new version, so either channel works. While CrewForge is 0.x, its
`preview` flag shows a Preview badge on the listing.

## Dependency updates

[Renovate](https://docs.renovatebot.com/) (Mend's hosted app) opens the pull requests that
keep dependencies and pinned versions current. Its configuration is `renovate.json`, which
extends the shared preset in `kubemoot/.github` (`default.json`). Dependabot version updates
are off; GitHub's Dependabot security alerts stay on.

- Renovate runs early on Mondays (US Eastern) and lists everything behind, pending or held
  in the "Dependency Dashboard" issue of the repository.
- Patch updates arrive as one grouped pull request per ecosystem, minor updates as another.
  Security fixes open at once, outside the schedule, with the `security` label.
- A pull request merges on its own only when it is a patch update or a security fix, its
  required checks pass, it touches nothing under `.github/workflows` or `.github/actions`,
  and no release sitting is under way (the organization variable `RELEASE_SITTING` is empty).
  Renovate's own auto-merge is off; a repository workflow turns on GitHub auto-merge.
- Minor updates wait for the maintainers' weekly pass. Major updates wait on the
  dashboard until a maintainer approves them there. Workflow-file updates take a maintainer's
  review and merge.
- Renovate pull requests are exempt from the sign-off check, as Dependabot's are; a
  maintainer reviews what they merge.

## Bump the pinned Kubemoot CRD schemas

`test/fixtures/kubemoot-crd-schemas.json` holds the v1alpha1 schema of each Kubemoot kind (descriptions left out) and
`test/fixtures/kubemoot-crd-schemas.pin` names the kubemoot/kubemoot revision it comes from. Never edit the JSON by hand.
After a Kubemoot release that changes a CRD, run `node scripts/sync-crd-schemas.mjs --git <tag or commit>` (add
`--repo <path>` for a local clone), commit the JSON and the pin together, and fix the tests that follow. To try an unmerged
Kubemoot change, copy its `operator/config/crd/bases` files into one directory and run
`node scripts/sync-crd-schemas.mjs --dir <directory> --ref <label>`; the pin then reads `dir:<label>` and
`--check` has no git ref to compare: it warns on a developer machine and fails when `CI` is set or a tag is built, until you re-pin with `--git` after the release. `node scripts/sync-crd-schemas.mjs
--check` (part of `npm run verify`) exits 1 when the committed JSON differs from the pinned ref's CRDs. CrewForge reads the
schemas of the connected cluster at run time, so the pin only drives the tests and the scaffold; ship CrewForge with or after
the Kubemoot release whose CRDs it pins.
