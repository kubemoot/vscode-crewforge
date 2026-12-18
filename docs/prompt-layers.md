# Prompt layers and the effective prompt

A crew's prompts live in markdown files, in layers. The **Prompt Layers** view in the CrewForge
activity bar shows them for each crew of your workspace and each crew on the cluster, and
shows what an agent reads once the layers are merged. The merge follows the Kubemoot operator's
rules, which are the authority: the preview shows what the operator hands the agent, as far as
CrewForge can read it.

CrewForge only reads. It never changes a prompt on the cluster. Edit the files in your crew
chart, and deploy the chart as you do for any other change.

## The layers

From lowest to highest:

| Layer | Where it comes from |
| --- | --- |
| Base | The Kubemoot defaults, shipped in the operator chart under `prompts/kubemoot/` (authored as `.kubemoot/`). On the cluster, PromptModules labelled `kubemoot.ai/layer: base` in the operator's Moot. |
| Moot archetype | The files of the MootArchetype of the agent's Moot: how crews ask each other and the Moot for help. On the cluster, modules in the operator's Moot labelled `kubemoot.ai/layer: moot-archetype` and `kubemoot.ai/archetype: <name>`. |
| Moot | `prompts/MOOT.md` of a Moot's install. On the cluster, modules labelled `moot` in the agent's Moot. |
| Crew archetype | The files of the CrewArchetype of the agent's Crew: the discussion among its agents. The files that name no role come first, then the files of the agent's role (`kubemoot.ai/role`, taken from `Agent.spec.discussRole`). On the cluster, modules in the operator's Moot labelled `crew-archetype` and `kubemoot.ai/archetype: <name>`. |
| Crew | `prompts/crew/`: `CREW.md` and any file that overrides a lower layer. On the cluster, only the modules in the agent's `spec.promptRefs`. |
| Agent | `prompts/agents/<agent>/`: `AGENT.md` and any file that overrides a lower layer, for that agent only. On the cluster, modules labelled `agent` with `kubemoot.ai/agent` naming the agent. |

Skills sit in `prompts/skills/<skill>/SKILL.md`. They load on demand, so the view lists them and
the merge leaves them out.

On the cluster, each file is a PromptModule, and CrewForge gathers modules for each agent the way
the operator does:

- A module in the agent's `promptRefs` takes the layer its `kubemoot.ai/layer` label names, or the
  crew layer without one. A crew-labelled module that no agent names is not merged, and the view does not list it.
- Base modules come from the operator's Moot only, the one the `crewforge.operatorNamespace`
  setting names (the setting Memory uses too). A module that claims the base layer elsewhere is not shown as one.
- An unknown layer label is read as the crew layer, and the row says so.
- A module with no `spec.file` is a legacy module. It is always a system file, its text is shown as
  written (no frontmatter is read), and its key is `legacy/<module>.md`, so it never replaces a named file.
- A module labelled `kubemoot.ai/answers: <kind>` with no `spec.file` provides `answers-<kind>.md`.
- An agent in onboarding or RTFM mode (the `kubemoot.ai/onboarding-mode` or `kubemoot.ai/rtfm-mode`
  annotation, or the `KUBEMOOT_ONBOARDING_MODE` or `KUBEMOOT_RTFM_MODE` environment variable, set to `true`) is
  given Kubemoot's default module of that kind (`kubemoot-onboarding`, `kubemoot-rtfm`, from the operator's
  Moot) as `answers-<kind>.md`, unless a module of its own answers the kind. A default yields to a module of
  the same layer and file.
- A `spec.file` with a path, `..`, a character outside letters, digits, `.`, `-` and `_`, or one of the
  names the operator writes itself (`system.txt`, `layers.json`, `model-binding.json`) makes the operator leave the module out.

## Archetypes

The two archetype layers come from the archetypes the operator resolved. CrewForge works none out itself: it reads
`status.archetype` of the Crew and of the Moot that owns the crew, and takes the files of those archetypes.

- The note on the **Archetypes** row, and the first lines of the preview, are the operator's own `ArchetypeResolved`
  message: the install default applied, the Moot's `allowedCrewArchetypes` refused the archetype the crew named, or the
  archetype is not installed.
- When `status.archetype` is empty (an operator that does not report it, or an archetype that is not installed), that side
  shows no archetype layer, and the row says why.
- An agent's `ArchetypeRole` condition (reason `ArchetypeRoleUnknown`) means its `discussRole` is not declared by the
  CrewArchetype, so it takes only the role-less files. The agent row says "role not declared by the archetype" and the
  preview shows the operator's message. Without that condition, CrewForge compares the role with the roles the CrewArchetype
  resource declares.
- A file written for a role shows the role next to its layer, in the view and in the preview. In one archetype layer a role
  file replaces a role-less file of the same name.
- A crew of a workspace chart shows no archetype layers: it has no Crew on the cluster whose status reports them. Deploy the
  chart and read the crew on the cluster.
- When the archetype resources, the Moot or the Crew cannot be read, the row says the read failed (and why) instead of
  showing an archetype, and no archetype layer is shown for what could not be read.

## The merge rules

- A file with the same name as a file in a lower layer replaces it. A new name adds.
- `system` files join into the system prompt by layer first (base, Moot archetype, Moot, crew archetype, crew, agent, so the
  more specific text comes later; in an archetype layer a role file comes after the role-less ones), then by `order`, then by module name, with a blank line
  between them. A module that sets no `order` has 100.
- `turn`, `tool` and `schema` files are looked up by name.
- Two modules of one layer that give one file are an error: the operator builds no prompt for the
  agent, and the preview says so. Only a Kubemoot default yields, and of two defaults the lower module name stays.
- A module the operator cannot read, or whose override fails the check below, is left out. The
  Agent shows the condition `PromptOverrideRejected`, and the other modules still merge. The preview lists them under
  "Left out by the operator", and the view marks the row.

## Frontmatter

A named file may start with a YAML block between two `---` lines (the first line is exactly `---`):

| Key | Meaning |
| --- | --- |
| `name`, `description` | What the file is, in the style of a Skill. |
| `use` | `system`, `turn`, `tool` or `schema`. The use is `spec.use` when the module sets it, then the frontmatter's, then `system`. A chart's `*.schema.json` file is read as `schema`. |
| `placeholders` | The `${...}` names the file uses. |
| `schema` | The JSON Schema file that describes the answer format. |
| `marker` | Strings the runtime matches in the text, which an override must keep. |

The operator reads the frontmatter strictly and does not pass it to the agent. An unknown key, a value of the wrong type,
YAML that does not parse, a fence that never closes, or a `use` outside the four makes it leave the module out.
A byte order mark before the first `---` means the file has no frontmatter for the operator, and CrewForge warns.
A file may hold several texts, each under a line `<!-- section: name -->`. The preview shows them as written.

## The override check

A module above the base layer that replaces a base file must keep what the runtime depends on:

- the same `use`,
- the same `placeholders` and `marker` lists (as sets),
- placeholders that match the `${name}` values its text uses, both ways,
- every declared marker present in its text,
- for a schema, every field the base schema requires.

CrewForge applies the same comparison and shows a failing module as left out. It needs the base file to compare against:
for a workspace chart it reads the cluster's base layer when a cluster can be reached.

## The view

The view has three ways to list an agent's files, chosen with **View** in the view's title bar (the line under the title says
which is on, and the filters). Order follows containment everywhere: base, Moot archetype, Moot, crew archetype, crew, agent.

- **As sent** (the default): each agent's files in the order and the groups a call sends them.
  - *Every call: the system prompt*: the system files, each with its layer, and "replaces" when it replaces a lower layer's
    file. The numbers are the places the operator wrote for each file into the agent's `layers.json` (`position`, from 1), shown
    only when the files joined with a blank line between them equal the agent's `system.txt`. CrewForge keeps no order of its
    own for them. When the operator records no positions the files are listed unnumbered under "Order unknown: this operator
    does not record positions."; when the joined files differ from `system.txt` the numbers are dropped and the group says the
    order is unverified. A workspace chart has no operator record, so its files are unnumbered.
  - *One per turn*: the turn files, each with the kind of turn that uses it (its file name without the extension).
  - *With a tool* and *With an answer (schema)*: the tool and schema files.
  - The last three groups say they are not part of the system prompt. Modules the operator leaves out and conflicts are listed
    under the agent too.
- **By layer**: the layers that hold files, then each agent with its own files, as in the rest of this page.
- **Assembled system prompt**: each agent's one system prompt, the row **Effective prompt**, opened as a read-only document.

Every file, group and agent shows an estimated token count. A top line over each agent's files reads "A call carries about X to
Y tokens of instructions": the system prompt plus one turn file, from the smallest to the largest. Tool and schema files attach
only to a call that uses them and are not counted. The numbers are estimates at four characters per token of what the agent
receives (the text without its frontmatter); the exact count depends on the model Kubemoot picks for each call.

**Filter** narrows what As sent and By layer list: replaced files only, files whose name contains a text, or files of one use
(system, turn, tool, schema). The numbers of the system files stay, so a filtered list still says where each file sits in the
system prompt.

Each crew lists an **Archetypes** row (the Moot archetype and crew archetype that apply, with the notes above in its tooltip), its layers that hold files, then one row per agent, then its skills. A file row
shows its `use` (and its role, for a crew archetype file), and "overrides base" (or moot or crew) when it replaces a lower file, or "left out
by the operator" with the reason in the tooltip.

- Click a file of a workspace chart to open the real file in the editor. VS Code edits markdown
  as it always does.
- Click a file of a crew on the cluster to open its content in a read-only document.
- An agent-layer module with no `kubemoot.ai/agent` label that no agent names appears under "Agent layer, no agent".

## What is read from a chart

CrewForge opens only the files a layer or a skill uses, under `prompts/` and `.kubemoot/`. A file
over 1 MB or a binary file is skipped, and the view says which.

## The effective prompt

Under each agent, **Effective prompt** (or the eye button on the agent row) opens a read-only
markdown document with the merged result:

- The archetypes that apply, with the install default, not-installed, not-allowed and unknown-role notes.
- The system prompt, one section per file, in the order the operator joins them.
- The files looked up by name, with their use.
- The modules the operator leaves out, with why.
- Above each section, a comment and a heading that name the file, its layer (and role), and the chart path
  or module it came from. A Kubemoot default says so.

The operator merges the real prompt, so the preview shows what the same rules give from the files and
PromptModules CrewForge can read, not what a pod runs. To see what a pod runs, read the agent's policy ConfigMap
through `kubectl kmoot prompt show`.

## Warnings

CrewForge marks these in the editor and the Problems panel as warnings, on the files of a
workspace chart that has a prompt file open, and again when you save one. The operator is the authority.

- A module the operator would leave out, with its reason: an override whose `use`, `placeholders` or `marker`
  differ from the base file's, whose text uses other placeholders than it declares, or lacks a declared marker, or that
  drops a required schema field; and frontmatter that cannot be read.
- A byte order mark before the frontmatter.
- A `schema` that names a file none of the layers the file reads from holds. This check runs
  when the base layer is loaded, since most schemas live there.

## Permissions

The view reads PromptModule, Agent, Crew, Moot and CrewArchetype objects (and lists the MootArchetype kind to know the cluster serves archetypes), and nothing else. It reads no ConfigMap and no Secret.
An account that cannot list PromptModules in the operator's Moot still sees the PromptModules of its own Moot, without the base layer.
