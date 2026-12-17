# Prompt layers and the effective prompt

A crew's prompts live in markdown files, in layers. The **Prompt Layers** view in the CrewForge
activity bar shows them for each crew of your workspace and each crew on the cluster, and
shows what an agent reads once the layers are merged.

CrewForge only reads. It never changes a prompt on the cluster. Edit the files in your crew
chart, and deploy the chart as you do for any other change.

## The layers

From lowest to highest:

| Layer | Where it comes from |
| --- | --- |
| Base | The Kubemoot defaults, shipped in the operator chart under `prompts/kubemoot/` (authored as `.kubemoot/`). |
| Moot | `prompts/MOOT.md` of a Moot's install. |
| Crew | `prompts/crew/`: `CREW.md` and any file that overrides a lower layer. |
| Agent | `prompts/agents/<agent>/`: `AGENT.md` and any file that overrides a lower layer, for that agent only. |

Skills sit in `prompts/skills/<skill>/SKILL.md`. They load on demand, so the view lists them and
the merge leaves them out.

On the cluster, each file is a PromptModule. Its `spec.file` is the file name and `spec.use` its
use. The label `kubemoot.ai/layer` (`base`, `moot`, `crew`, `agent`) gives its layer, and
`kubemoot.ai/agent` names the agent of an agent-layer module. CrewForge reads base-layer modules from the operator's Moot (`kubemoot`) only, so a module that
claims the base layer elsewhere is not shown as one. A `spec.file` that holds a path separator or is
`.` or `..` is refused and the module name is used instead. A PromptModule written before
layers, with only `spec.content` and `spec.order`, is read as a crew-layer system file named
after the module with `.md` added.

## The merge rules

- A file with the same name as a file in a lower layer replaces it. A new name adds.
- `system` files join into the system prompt by layer first (base, Moot, crew, agent, so the
  more specific text comes later), then by `order`, then by file name, with a blank line
  between them. A file that sets no `order` has 100.
- `turn`, `tool` and `schema` files are looked up by name.
- Two files with one name in one layer cannot both be read. The one whose path or module name
  sorts last is used, and the preview says so.

## Frontmatter

A file may start with a YAML block between two `---` lines:

| Key | Meaning |
| --- | --- |
| `name`, `description` | What the file is, in the style of a Skill. |
| `use` | `system`, `turn`, `tool` or `schema`. A file without it is `schema` when its name ends in `.schema.json` and `system` otherwise. |
| `placeholders` | The `${...}` names the file uses. |
| `schema` | The JSON Schema file that describes the answer format. |
| `marker` | Strings the runtime matches in the text, which an override must keep. |
| `order` | Where a `system` file joins within its layer; the default is 100. |

## The view

Each crew lists its layers that hold files, then one row per agent, then its skills. A file row
shows its `use`, and "overrides base" (or moot or crew) when it replaces a lower file. Hover for
the file it replaces and its description.

- Click a file of a workspace chart to open the real file in the editor. VS Code edits markdown
  as it always does.
- Click a file of a crew on the cluster to open its content in a read-only document.
- The base layer of the cluster is read too for a workspace chart, when a cluster can be
  reached, so an override has the file it replaces to be compared with. Without a cluster, the
  chart's own layers still show.

## The effective prompt

Under each agent, **Effective prompt** (or the eye button on the agent row) opens a read-only
markdown document with the merged result:

- The system prompt, one section per file, in the order the operator joins them.
- The files looked up by name, with their use.
- Above each section, a comment and a heading that name the file, its layer, and the chart path
  or module it came from.

The same rules compute the preview for a chart and for the cluster, from the files and
PromptModules CrewForge can read. The operator merges the real prompt, so the preview shows what the documented
rules give, not what a pod runs. To see what a pod runs, read the agent's policy ConfigMap
through `kubectl kmoot prompt show`, once your Kubemoot version has it.

## What is read from a chart

CrewForge opens only the files a layer or a skill uses, under `prompts/` and `.kubemoot/`. A file
over 1 MB or a binary file is skipped, and the view says which. An agent-layer module with no
`kubemoot.ai/agent` label appears under "Agent layer, no agent", since no agent reads it.

## Warnings

CrewForge marks these in the editor and the Problems panel as warnings, on the files of a
workspace chart that has a prompt file open, and again when you save one. The operator's admission webhook is the authority and may refuse a change that
CrewForge only warns about.

- An override whose `placeholders` or `marker` differ from the file it replaces.
- A `use` that is not `system`, `turn`, `tool` or `schema`.
- A `schema` that names a file none of the layers the file reads from holds. This check runs
  when the base layer is loaded, since most schemas live there.
- Frontmatter that cannot be read (bad YAML, no closing `---`, or a block over 200 lines). The file is read as all body.

## Permissions

The view reads PromptModule and Agent objects, and nothing else. It reads no ConfigMap and no Secret.
An account that cannot list PromptModules across the cluster still sees the PromptModules of its own Moot, without the base layer.
