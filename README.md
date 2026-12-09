<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/kubemoot/vscode-crewforge/main/.github/assets/kubemoot-horizontal-white-text.png">
  <img src=".github/assets/kubemoot-horizontal-color.png" alt="Kubemoot" height="64">
</picture>

# CrewForge for Kubemoot

[![Latest release](https://img.shields.io/github/v/release/kubemoot/vscode-crewforge?sort=semver)](https://github.com/kubemoot/vscode-crewforge/releases/latest) [![Build status](https://github.com/kubemoot/vscode-crewforge/actions/workflows/ci.yaml/badge.svg?branch=main)](https://github.com/kubemoot/vscode-crewforge/actions/workflows/ci.yaml?query=branch%3Amain) [![License: Apache 2.0](https://img.shields.io/github/license/kubemoot/vscode-crewforge)](https://github.com/kubemoot/vscode-crewforge/blob/main/LICENSE) [![OpenSSF Scorecard](https://img.shields.io/ossf-scorecard/github.com/kubemoot/vscode-crewforge?label=openssf%20scorecard)](https://scorecard.dev/viewer/?uri=github.com/kubemoot/vscode-crewforge)

CrewForge is a VS Code extension for building and running [Kubemoot](https://kubemoot.org)
crews. Create a crew, edit it as code, lint it, deploy it to a Moot, ask it questions,
and run its fitness scenarios, all from the editor.

It works through your kubeconfig, the same way `kmctl` does: any cluster your `kubectl` can
reach works, no crew needs a public address, and no extra credential is involved.

![The Kubemoot view in VS Code: Moots lists the Help Desk crew (helpdesk in crew-helpdesk) with its agents, prompts, MCP servers, tools, and policies, and no Models of its own because the crew selects from the cluster's catalog, and Crew Sources lists its chart in the workspace, deployed and in sync, with the same groups.](docs/screenshots/views.png)

## Install

Install CrewForge from the VS Code Marketplace. For other editors (Open VSX) and the
offline `.vsix`, see [Install and connect](https://kubemoot.org/docs/ecosystem/crewforge/install-and-connect/).

You need VS Code 1.95 or later and a kubeconfig with access to a cluster that runs the
Kubemoot operator. Developing a crew also needs `helm` (deploy and lint), `kubectl`
(bundles of plain manifests), and a current [`kmctl`](https://github.com/kubemoot/kmctl/releases)
release (create). CrewForge reads the kubeconfig from the `crewforge.kubeconfig`
setting, else `KUBECONFIG`, else `~/.kube/config`. VS Code started from the Dock or
Start menu does not see a `KUBECONFIG` exported in a terminal, so point CrewForge at the
file with **CrewForge: Select Kubeconfig File**, which opens in the folder of the first
file in `KUBECONFIG`, else in `~/.kube`. If the path is a folder or missing,
CrewForge says so and names the command.

## A 60-second tour

1. Click the Kubemoot mark (the round table) in the activity bar. **Moots** reads the
   cluster first (it says "Reading Moots..." until the read ends, never "no Moots" for a read
   in progress) and then lists the Moots you may view: Moot, then its crews, then each crew's
   agents. The connection context shows in the view's description, and **Moots Overview** in
   its menu opens the page of every Moot. Each row is a name and a short status; a click opens
   the object's page, where the detail lives. **New Moot...** in the title bar opens a form that asks for the name (checked as you type, with a link to the Kubernetes naming rules) and a box, ticked by default, that lets anyone who can reach the door ask (a try-out, the same setting kmctl's scaffolded Moot carries, with the same warning to turn it off and set an identity before anyone else can reach the space); it applies the Moot and opens its page; **Edit Moot** opens a form of labelled fields (the name pattern for its space, read-only once the Moot has its space, the sign-in address, client id and the Secret that holds its key, and the same try-out box for anonymous asking), checked as you type, with Save and Cancel; a refused Save keeps the form open with what you typed and the reason; it keeps the rest of the Moot as it is. **Live > Open in Editor** still opens the manifest. **Delete** shows "Deleting" with progress until the Moot is gone, and its page then says it was deleted.
   **Crew Sources** lists the crews you added: it starts empty, and **Add Crew...** opens one form
   page with two choices. **Create a new crew** asks for a display name and a Kubernetes name (it
   follows the display name until you edit it), and a folder with **Browse...** (the last folder you
   used, else the workspace root), shows the path it will create, and scaffolds the crew with
   `kmctl crew init` (`kmctl create` on an older kmctl), adds it to the list and opens its page.
   **Add an existing crew** searches a folder and lists the crews found, each with its kind and its
   path inside the folder; the ones already listed show checked as "already added", and **Add 2 crews**
   adds the ones ticked. Enter in a field presses the main button when the form is valid, Escape
   cancels, and problems show on the page. **Remove from List** forgets a crew and keeps its files.
   Each crew shows by its display name, such as "Help Desk". Inside a crew, agents and prompts show their short name (the display-name annotation, else the Kubernetes name without the "<crew>-" prefix); the tooltip keeps the full Kubernetes name. A new crew is one coordinator; add agents afterwards. A row says where the crew is
   deployed ("Not deployed", "Deployed to Moot oguide", "Deployed to 2 Moots") and adds ", edited"
   with a delta icon when the source differs from what runs; its tooltip says what differs.
   The chart version of 0.0.0 that git holds never counts as a difference.
2. Choose **Ask** on a deployed crew. A chat opens; type a question and press Enter. Each
   agent reports as it works, then the crew's answer follows, with how long it took.
   Under the answer, **The Moot** folds open to show what each agent said. The **...**
   menu in the chat header stops, pauses, resumes, renames, copies, saves, and deletes the
   conversation. With `crewforge.dashboardUrl` set, **Open in the Moot** under an answer
   shows the agents' deliberation in the Kubemoot dashboard.
3. Expand a crew to see every part of it: Agents, Prompts, Skills, Models, RAG Sources,
   Tools (one group listing the MCP servers, each expanding to its tools), Policies, Notifications,
   Fitness, and Deployment. A row is a name and a short status (Ready, Missing, Shared); click
   it for the object's own page with its role, order and model facts, and the same Overview,
   Source, Live, Diff tabs (an Agent also has Runtime). A Flux-managed crew's Overview shows
   the HelmRelease: ready, revision, last attempt and drift. Objects the crew
   shares with others, such as a cluster's ModelServer, are marked *shared*. A crew that
   ships no Models selects from the cluster's model catalog, so its Models group lists the
   ModelServers that publish the catalog, each with the models it offers. Click a
   crew, deployed or in your workspace, for its page: **Overview**, **Source**,
   **Live** (YAML, JSON or KYAML, normalized or raw, chosen in the tab's Format dropdown, with **Open in Editor** for a read-only document; `crewforge.yamlFormat` sets the default),
   **Runtime** (read-only pods as `kubectl get pods` shows them, each opening to its containers with their images, state and a **Logs** button; usage and events), and **Diff** tabs. A Moot has a page too, with
   Overview, Live and Runtime. A crew's state reads the way Kubemoot reports it: `Ready` means
   the crew is reconciled as declared, while a reconciled crew whose models are away shows
   `WaitingForCapacity` and a warning, with the model catalog's reason ("waiting for an
   accelerator: ...") in its tooltip, its dashboard, and the chat input. A crew answers only
   when it is reconciled, in phase `Ready`, and its `CapacityAvailable` condition is True
   (on a Kubemoot without that condition, when it is reconciled and `Ready`). The dashboard's
   Live status also shows the last retention cleanup and any invalid retention.
   The dashboard's **Context cost** section shows what each agent's context costs, read
   from the Crew status (`status.context` and `status.agents[].context`) and never computed
   by CrewForge: the crew's total prompt and tool-definition characters, and per agent its
   prompt characters, tool-definition characters and tool count, and per model the last and
   average prompt tokens the model server counted. An agent that has not reported shows
   "no report yet", never zero.
4. Right-click a folder in the Explorer and choose **New Kubemoot Crew Here** to scaffold
   kmctl's starter crew with `kmctl create --chart`: a small, working crew that reads its
   own Moot, with 1 to 5 specialists. It ships no models and names no model server:
   its scheduling policy states what it needs, a model that can call tools, and the
   cluster's model catalog supplies the models. Name it in plain words; CrewForge suggests
   the Kubernetes name from it, and **Rename...** later changes either on one form. **Create Crew Here...** on a Moot opens a form titled "New crew in Moot X" that creates the crew and then deploys it to that Moot. Creating a crew
   needs `kmctl`: when it is missing or too old, the message names the path searched, the
   version found and the version needed, and offers **Open Releases**.
5. Edit it, or use **Add Agent...** (a form: the agent's name, what it does in plain words, how it takes part as a tooler, analyst or researcher, and an optional category label of your own; it writes the agent's manifests into the source, with `kmctl agent add` when kmctl has it), **Add a PromptModule (Instructions)...** and the other **Add** entries on a group in Crew Sources, each one a form, to add a
   PromptModule, a Skill, a Model, a RAG source, an MCP server, a scheduling policy, a notification sink and more. **Edit Scheduling Needs...** (also a form) on
   the Models group states what the crew needs for a phase, such as triage or mulling, in
   its CrewSchedulingPolicy: the abilities a model must have (tool-calling, reasoning,
   vision), the size it prefers (small, medium, or large, by parameter count), and how
   much it favors the model the cluster measured faster (`preferFaster`). It names no
   model; the cluster's model catalog supplies them. **Add Crew-Local Model
   (Advanced)...** is there for a crew that must bring its own: it writes the Model's
   parameters and abilities, and warns first that a crew with Models of its own stops
   using the catalog. The status bar says where the crew stands against its deployment:
   not deployed, deployed, or edited since it was deployed (the row's tooltip says what differs). **Lint** checks the chart against your cluster's
   schemas.
6. Choose **Deploy to Moot...** to run it with Helm or as a bundle in a Moot you pick, and the
   channel it goes by when more than one applies. A crew source whose git checkout is behind its
   upstream gets a warning first, from git's own state. A source deploys the version its release build would stamp: the newest `vX.Y.Z` tag of its git repository goes on the chart and on every image tag git holds as `0.0.0`; a chart or bundle that holds no `0.0.0` needs no tag, and one that does deploys as it is, with the progress saying "no release tag found, deployed the chart's own version", when the repository has none. Deploy to Moot asks the Moot, then the channel (Helm chart or plain manifests), then one confirmation naming both with the steps it takes. The progress names both sides, "Deploying crew X to Moot Y", and ends when every agent is Ready or waits on something the cluster explains (an accelerator, an image that cannot be pulled, no room to schedule). Then **Ask**, **Run Fitness**, and
   **Redeploy** after each edit; Redeploy keeps the channel the crew already uses. A deployed crew carries its fitness scenarios: its
   Fitness group runs all of them, a batch you pick, or one. A run asks first: it deletes all of the crew's memory in its Moot before every trial and does not restore it, and the question offers **Export Memory First...**.

### Edit a crew like code

A crew is a folder of YAML and ADL in git, and the editor treats it that way.

- **References.** In a crew's manifests, **Go to Definition** (F12) on a name in an
  Agent's `promptRefs` opens the PromptModule that declares it, and on a `crewRef` opens the
  Crew. **Find All References** from a PromptModule or Crew name lists every place that
  names it. Typing a name in `promptRefs` or after `crewRef:` offers the names the crew
  source declares. A name no object of the source declares is a warning in the Problems
  panel (the module may be installed in the cluster; check the spelling). This reads a
  chart the way it renders, and it works with no cluster.
- **Schema.** Red Hat YAML checks the manifests against the Kubemoot schema. `kmctl create`
  writes the workspace settings that point it at the schemas of a Kubemoot release, so a new
  crew opens with no Problems and no cluster. Connected, the cluster's own schema is also
  offered. Lint leaves the schema of a file the YAML extension checks to it, so a misspelled
  field is one problem, and still checks the Helm templates the YAML extension does not read.
- **ADL.** `.adl` files, and the `content` of a PromptModule and the `testContent` of a
  fitness scenario in YAML (and in a chart's templates), are highlighted as ADL: keywords,
  `DEFINE` scopes, constants, strings, comments, and `${agent.tools}` placeholders. The
  language also gives `#` line comments and bracket pairs.

### Tooltips

Every view, tree item, command, status bar item, page heading, table column, and button says
what it is or does in a tooltip: hover it, or tab to it in a page and the tooltip shows. The
terms use the Kubemoot dashboard's definitions, so the two say the same thing. The texts live
in `src/definitions.ts`, and a test fails when a command, tree item, or page control has none.

### Crew memory

Every crew and every Moot has a **Memory** row in the Moots view (right-click a deployed crew or a Moot
for **Memory**, **Export Memory...** and **Import Memory...**; right-click the Memory row itself for **Export Memory...**, **Refresh**,
**Add Fact...**, **Import Memory...** and **Clear All Facts...**, the same actions the page offers). The page is an inspector of the facts:
a count, a search over topic, key, text and agent, filters by topic and by the agent that added a fact,
the facts grouped by topic with their text, the agent and when (hover the time for the Moot thread it was
learned in), and **Copy**, **Edit** and **Delete** on each. Entries the export left out (a fact that holds
a credential is never exported as memory) show as counts with the reason, never their text. A Moot's
page shows what all of its crews share. An empty memory says what memory is in a sentence.

Changes go through the operator's report routes, the same ones `kmctl memory` uses, with your own
credentials: **Edit** opens a form with the fact's text, then asks you to confirm naming the crew or
the Moot; **Delete** confirms the same way; **Add Fact...** opens a form for a topic, a key and the text; **Clear All...** asks you to type the name of the crew or
the Moot on the page itself, beside a Clear button that stays off until it matches. Each needs `update` on the Crew (on the Moot for a Moot's memory), and, through the
report API, the matching `reports.kubemoot.ai` rights; when the cluster says your account lacks them,
the buttons stay grey with the reason on the page. **Export...** saves the OMPI export as
`<crew>-memory-ompi.zip` (`<moot>-moot-memory-ompi.zip` for a Moot's memory) in a folder you pick.
**Import...** picks an OMPI export zip, shows what it holds (facts, topics and protocol version 0.6), asks
you to confirm naming the crew or the Moot, sends it, and reports the facts added, merged,
replaced and refused. A zip that is not an OMPI export, or names another protocol version, sends nothing.
A fact whose topic or key the operator would refuse (anything but letters, digits, dots, hyphens and
underscores) can be copied but not changed here.

When the operator serves its aggregated report API (`reports.kubemoot.ai`, a chart value), CrewForge
reads the export through the API server with your own kubeconfig, whatever it signs in with (a client
certificate, OIDC or a token): no port-forward and no ServiceAccount token. Kubernetes RBAC decides:
you need `get` on the Crew, and the API server's own check of the report path, which the operator
chart's `reports-api` ClusterRole grants. An absent or not-ready report API is not an error:
CrewForge falls back to the way below, and so does a `crewforge.tokenServiceAccount` setting.
Any other failure, such as the API server refusing your credentials, is reported and does not fall back.

Otherwise CrewForge reads the export from the Kubemoot operator's report service
(`GET /memory-export/{namespace}/{crew}`), through a port-forward to the operator's pod with
your kubeconfig's bearer token, so Kubernetes RBAC decides: you need `get` on the Crew. The
port-forward needs `get` on services, `list` on pods and `create` on `pods/portforward` in
the place the operator is installed (`kubemoot`; set `crewforge.operatorNamespace` otherwise). A
kubeconfig that signs in with a client certificate uses the same `crewforge.tokenServiceAccount`
setting as the chat (see below), which mints a short-lived token for the memory view too. When the
kubeconfig has no token and no ServiceAccount is set, the memory page says so and offers **Choose a
ServiceAccount...** (it lists the ServiceAccounts in the crew's Moot and where the operator is installed that you
may create tokens for, and keeps your pick in that setting) and **Open Setting**. An operator without
the endpoint is reported as too old.

The status bar always shows the context CrewForge is connected to. If the cluster cannot
be reached, CrewForge says so in plain words and offers **Select Kubernetes Context**.

CrewForge writes only Kubemoot resources and Helm releases of them. It never creates,
changes or deletes anything else: a Moot is cluster scoped, and the operator sets up the space it
owns and removes it, with the crews and data in it, when the Moot is deleted.

**New Moot...** asks for a name (the project's, a valid Kubernetes name) and whether anyone who can reach the door may ask (a try-out; a kubeconfig with a client certificate has no token to check), applies the Moot, and
opens its page. When Ask says the door has no token to check, **Edit Moot** there opens the same box. The pattern for the Moot's space in the cluster (`spec.namespacePattern`; one `*` stands for the name) and
whether the door signs people in at an OpenID Connect provider are set afterwards: **Edit...** opens the live Moot's spec in a file of its own and applies it when you save (a Kubernetes name cannot change in place, so **Rename...** makes a copy: see below), and **Delete...** names the Moot's crews and says its crews and data go with it, and offers to open each
crew's memory page first so you can export it; it then deletes only the Moot resource, and the operator
removes the rest. Deleting needs `delete` on that Moot.

**Rename...** is offered on a Moot with no crews, in the right-click menu and on the Moot's page. Kubernetes cannot rename an
object, so it opens a form with the current name selected, checks the new name as you type (the same Kubernetes naming rules,
with a link to them, and whether the name is free), then makes a new Moot with the same spec (its door, access and every other
setting) and the same labels and annotations, waits until the new Moot reports Ready, carries the Moot memory over (an export from
the old Moot, an import into the new one, and a check that both hold the same number of facts), reads the old Moot once more, deletes it
and waits until it is gone, and selects the new Moot in the tree. The new Moot is created, never merged into: a name that appears
while the rename runs is refused. The wait follows what the cluster reports, with the steps shown. If any step fails it stops and says
what happened in plain words; the old Moot is deleted only after the new one is Ready and holds its memory, and only if it still has
no crews. A new Moot left behind by a failed rename can be deleted from the message. A Moot with no crew has no way to read its memory,
so CrewForge asks before renaming it without. For a Moot with crews the page greys **Rename...** with
"Move or delete its crews first", and the tree hides it. A Moot that Flux applies from git is refused too: rename its manifest in git.

### Asking a crew that knows who is asking

**Ask** reaches the door of the crew's Moot over a port-forward to its pod, the way `kubectl
port-forward` does, and sends your kubeconfig's bearer token with each request. (The API server's
service proxy would strip it.) The door is the Moot's door: CrewForge reads the Moot's
`status.doorAddress` and forwards to that Service, and every request names the crew it asks
(`/api/v1/discussions/<crew>`). The Moot's `spec.door.access` decides who may ask, so the door
uses the token to know who you are and keeps each conversation for the caller that started it.
Every crew has a Moot, and a crew's Moot is the Moot whose `status.namespace` is the
crew's own: the operator creates one when none is declared. Until it exists CrewForge reports "the Moot is being created"
and sends nothing, and a Moot that has no door address yet is reported as not ready.
CrewForge never shows or logs the token. The port-forward needs `get` on services, `list` on
pods, and `create` on `pods/portforward` in the crew's Moot, and to be listed the Moot that owns
that space by the reports API (which needs `get` on crews there; without the reports API, `list` on
`moots`). An account that may not read the Moot sends nothing, and the message says what it needs.

Behind a Moot's door the chat's conversation list covers every crew of the Moot, not one:
a conversation belongs to the Moot and may continue with another crew, so each entry names the
crews that answered it (from the door's `GET /api/v1/conversations`), and a conversation begun with
one crew goes on with the crew whose chat you are in. While the Moot is being created the list is the
crew's own.

A kubeconfig that signs in with a client certificate (for example kind or k3s) has no bearer token. When
the crew requires one, set `crewforge.tokenServiceAccount` to `NAMESPACE/NAME` of a ServiceAccount
you may `create` on `serviceaccounts/token`. CrewForge then mints a ten-minute token for it, and
the crew sees that ServiceAccount as the caller; the Kubernetes audit log records who minted it.
Add `crewforge.tokenAudiences` when the Moot lists `tokenAudiences`. A refusal says which of these
is missing: the crew requires a token (401), your identity may not use the crew (403), or the
conversation is not yours (404).

### Moots

A Moot is a first-class kind in CrewForge. **Moots** lists each Moot by name with how it stands; click it
for its page: its door, where people sign in, its crews, conditions and events, its manifest on the Live
tab, and the pods it runs on the Runtime tab. Every kind that has both a row in a view and a page (a Moot, a crew, a crew
source, an agent and the other objects of a crew, the memory of a Moot or a crew, and a crew's fitness) offers one list of actions:
the right-click menu of its row and the page's buttons plus **More** hold the same actions, under the same names, in the same
order and groups (**More** draws a separator where the menu does). The primary actions are the page's buttons. An action that does
not apply is greyed on the page, with the reason as text beside it, and hidden from the right-click menu, which cannot show a
reason. A test compares the menus in `package.json` with each page's list, so the two cannot drift apart. For a Moot the list is
Ask, Create Crew Here..., Deploy a Crew Source Here..., Edit..., Rename..., Memory, Export Memory..., Import Memory..., Copy Moot
Name, Sign In and Sign Out, Refresh and Delete...; for a memory, Export Memory..., Refresh, Add Fact..., Import Memory... and
Clear All Facts.... **Deploy to Moot...** asks which
Moot, from a pick of the cluster's Moots. CrewForge creates no other object: a Moot is made by **New Moot...**,
and the operator makes the space it owns. The YAML language server checks a Moot against the schema the
cluster serves, so a misspelled field is an error. A crew chart never renders a Moot: a Moot is cluster scoped and
named for its project, and a crew can only narrow who may ask it. The access, identity, connected accounts and
network settings that used to sit on a Crew live on the Moot's `spec.door`, and CrewForge no longer offers them on a Crew.

### Who CrewForge acts as

A Moot's page and a crew's chat page each carry one line that says who CrewForge acts as at that Moot's door:

- **Signed in as alice at idp.example.org** when the Moot's door signs people in at that provider and you have a sign-in.
- **Not signed in** when the door signs people in and you have none; **Sign In to a Crew Identity Provider...** on the Moot page (or **Sign in** in the chat) makes one.
- **Acting as your kubeconfig user dev-admin** when the door takes Kubernetes tokens: the user your current context names.
- **No token is sent: ...** when the Moot names a sign-in CrewForge cannot use, with the reason. CrewForge never falls back to your Kubernetes token there.

The line follows a change of context and any sign-in or sign-out, whether made here or in the Accounts menu. It never shows a token or any part of one, and CrewForge never writes one to its output.

**CrewForge: Sign In to a Crew Identity Provider...** sits beside **Sign Out of a Crew Identity Provider...** in the palette and on the Moot page. It asks you to approve the provider the Moot names, then asks VS Code for a session from CrewForge's own provider (the same sign-in the chat page uses), so there is one flow.

### Signing in to a Moot that checks who is asking

A Moot whose `spec.door.access.oidc` names an identity provider (`issuerURL`, `audience`,
and optionally `caBundle`) accepts people who sign in there. The sign-in belongs to the Moot's
door audience, so one sign-in covers every crew of the Moot; the approval below is asked once
per provider and audience. Open the chat: the page shows **Sign in**
instead of an input, with an (i) that says what it does. Press it and CrewForge opens your browser at
the provider, after a dialog that names the crew you asked from, the provider and the audience and asks you
to approve them (a Moot is writable by anyone with rights in its Moot, so CrewForge never asks a
provider for a token for it unasked; the approval is kept with the sign-in, and a Moot that later names
another audience or certificate authority asks again). It uses the authorization code flow with PKCE and returns to a one-time listener on
`127.0.0.1` (a random port, closed after the first answer; a request with a wrong `state` or another
Host is refused). CrewForge then sends your ID token as the bearer, to that Moot's door only. The
kubeconfig is still how CrewForge reaches the cluster, and Kubernetes never sees you.

- **Where the sign-in lives.** In VS Code's secret storage (your operating system's keychain), one
  sign-in per provider, client id and door audience. It is renewed with the refresh token before it ends; when it cannot
  be, the page asks you to sign in again. Nothing is written to settings or workspace state.
- **Signing out.** Run **CrewForge: Sign Out of a Crew Identity Provider...**, or use the Accounts menu
  (**CrewForge Crew Sign-in**).
- **Moots that take Kubernetes tokens** (a Moot with no `oidc` block) behave as before.
- **Remote windows (WSL, SSH, containers).** The extension host runs where the code is and the browser
  runs on your machine, so CrewForge asks VS Code for the address your browser can reach
  (`vscode.env.asExternalUri`). VS Code forwards the port, and CrewForge sends that exact address as the
  `redirect_uri` in both the authorization request and the token exchange. In WSL the forwarded address is
  `http://localhost:<port>/callback`, usually on a different port than the listener's own. The listener
  answers only requests whose Host is `127.0.0.1` or `localhost` with its own port or the forwarded one.
  The listener binds only 127.0.0.1, so `localhost` must reach it through VS Code's forwarder; do not run another service on the forwarded port. A window that forwards to anything else (a public HTTPS address, as in Codespaces) is refused with a
  message, because the callback would leave the loopback.
- **Limits.** The provider must be an HTTPS URL.

**What an installer adds at the identity provider.** Register CrewForge as a public client (no secret)
with the id in the `crewforge.oidcClientId` setting (default `crewforge`), allow a loopback redirect on
any port (`http://127.0.0.1:<port>/callback` in a local window, `http://localhost:<port>/callback` in a
remote one), and let it ask for the scopes `openid profile email groups offline_access`. CrewForge also
asks for the door's audience through Dex's cross-client scope `audience:server:client_id:<audience>`
(skipped when the client id is the audience), so the door's client must list `crewforge` as a trusted peer.

**Dex.** Dex accepts a loopback redirect on any port and any path (`http`, host `localhost` or a loopback
address) only for a public client that lists **no** `redirectURIs` at all (`validateRedirectURI` in
`server/authflow/request.go`, read on Dex master; v2.46.1 was the latest release at the time). A client that lists any
`redirectURIs` gets an exact-match check, and a random port can never match it. So leave `redirectURIs`
out of the CrewForge client. If an install must list redirect URIs, list the exact local and forwarded
addresses, which change on every sign-in, so this is not workable and another provider that supports
RFC 8252 loopback ports is needed.

```yaml
staticClients:
  - id: crewforge
    name: CrewForge
    public: true                # no redirectURIs: Dex then allows any loopback port
  - id: kubemoot-door           # the audience the Crew names
    name: Kubemoot door
    secretEnv: DOOR_CLIENT_SECRET
    trustedPeers: [crewforge]
```

### Stopping, pausing, resuming and deleting a conversation

A chat with a crew that has answered at least once can act on the conversation on the crew
itself, through the same gateway connection and token as **Ask**. The **...** menu in the chat
header, and the one on each saved conversation in the list (on hover or focus), offer:

- **Stop**, **Pause** and **Resume** send the control to the conversation's running turns.
  Which of them a menu offers comes from the crew's own state read
  (`GET /api/v1/discussions/{crew}/{conversationId}/state`), read when the chat opens, every few
  seconds while a turn is queued, running or paused, and after each action, so a conversation
  running elsewhere (the dashboard, `kmctl`) offers **Stop** and **Pause** too. A question that
  still waits in the crew's queue offers **Cancel** alone and the chat says where it waits
  ("2 questions ahead"). A crew whose gateway cannot say leaves the menu to the turn in this chat.
- **Stop** says what happened, in the gateway's outcome: stopped, cancelled (the question was
  still queued), nothing to stop, or a warning that the crew did not confirm and the work may
  still be running. A question the crew has just taken answers 409 (stop again in a moment).
- A turn you stopped is saved as "Stopped by you. The crew did not answer this turn.", never as
  the crew's answer.
- **Delete from the crew** asks first, then removes the conversation from every place the crew
  keeps it (history, the agents' messages, workspace, scheduled reminders, learned memory facts)
  and shows what it removed in each store and what it cannot remove (logs and backups). A
  conversation that is still running offers **Stop and delete**. A delete that could not clear
  every store says which, and repeating it removes what is left. The copy on your computer stays;
  **Delete from this computer...** in the header menu removes that one.

The owner of a conversation acts without a reason. For another caller's conversation the gateway
needs the `kubemoot-conversation-controller` role and a reason: CrewForge asks for one (1 to 200
characters) when the gateway says it is needed and sends it as `Kubemoot-Access-Reason`, which the
crew records in its audit log. A refusal says which of these is missing: no token (401), an
identity that may not use the crew (403), a conversation that is not yours or not there (404),
nothing running or still running (409), or a store that failed (500).

### Live updates

An open chat listens to the crew's conversation events (`GET /api/v1/discussions/{crew}/events`,
server-sent events) through the same port-forward, once per crew. An event says only that a
conversation has something new, such as a late answer, a scheduled reminder that fired or a
follow-up; it carries no content. CrewForge marks that conversation in the list with a dot, reads
the conversation shown again from your saved copy, and says so under the chat. The mark clears when
you open the conversation or ask in it. A dropped connection opens again and resumes after the last
event received (`Last-Event-ID`), so no news is lost or repeated; CrewForge never subscribes to NATS.
A gateway that is older than the event stream is left alone. The crew sends events only for
conversations you own.

## Documentation

The full documentation is on kubemoot.org:

- [CrewForge overview](https://kubemoot.org/docs/ecosystem/crewforge/)
- [Install and connect](https://kubemoot.org/docs/ecosystem/crewforge/install-and-connect/)
- [Develop a crew in VS Code](https://kubemoot.org/docs/ecosystem/crewforge/develop-a-crew/),
  the whole loop step by step
- [Views and dashboards](https://kubemoot.org/docs/ecosystem/crewforge/views-and-dashboards/),
  every view, tab, and action, and what each changes
- [Fitness from the editor](https://kubemoot.org/docs/ecosystem/crewforge/fitness/)
- [Settings and permissions](https://kubemoot.org/docs/ecosystem/crewforge/settings-and-permissions/)
- [Troubleshooting](https://kubemoot.org/docs/ecosystem/crewforge/troubleshooting/)

## Develop

This section is for working on CrewForge itself; using it needs only the install above.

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

With this repository open in VS Code, F5 starts a second VS Code window (the Extension
Development Host) running your local build.

The tests replay discussion streams recorded from a live crew (`test/fixtures/*.sse`).
The VS Code glue runs against a small fake of the `vscode` module (`test/vscodeFake.ts`)
and a local stand-in for the Kubernetes API (`test/fakeApiServer.ts`); the chat page's
script runs in jsdom against the page the panel generates.
To record a new one:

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
and Open VSX (see [CONTRIBUTING](CONTRIBUTING.md)).

## Community and contributing

Kubemoot is an independent open-source project under the Apache License 2.0. Contributing, support, governance, the code of conduct, security reporting, and releases are documented in one place: the [Community section of kubemoot.org](https://kubemoot.org/docs/community/). Ask questions and share ideas in [GitHub Discussions](https://github.com/orgs/kubemoot/discussions). Write to moot@kubemoot.org for anything else. Use security@kubemoot.org only to report a vulnerability, privately.

## License

Apache License 2.0. See [LICENSE](LICENSE).
