# Create a crew and its agents

CrewForge creates crews and agents in the form Kubemoot 0.99 reads. It writes manifests only: the operator owns the Moot's space, the Jobs and the lifecycle.

## A new crew

**Add Crew** runs `kubectl kmoot crew init` with the name, the display name and the folder you give.
It also asks for the **CrewArchetype** the crew runs on: how its agents work together (roles, phases, signals). The
page lists the CrewArchetypes of the cluster you are connected to and chooses `panel`, the one the operator installs.
When the cluster cannot be read, the field is text and keeps `panel`. The crew names the archetype in `Crew.spec.archetype`.

`kubectl kmoot crew init` has two flags that look alike:

- `--template kubernetes-reader|coordinator` picks the shape of the scaffold. CrewForge leaves it to kmoot's default.
- `--archetype NAME` names the CrewArchetype. CrewForge passes the one you chose.

A kmoot that has no `--template` reads `--archetype` as the scaffold shape, so CrewForge passes `--archetype` only to a
kmoot whose `crew init` help lists `--template`. Install the current kmoot release to choose the archetype.

## A new agent

**Add Agent** asks for a name, what the agent does and how it takes part. kmoot adds the agent itself when it can
(`kubectl kmoot agent add`). Otherwise CrewForge writes the agent in the layered form:

- In a chart that keeps its prompts as files (it has `prompts/order.yaml`, as the reference crews do): the agent's prompt
  as `prompts/agents/<crew>-<name>/AGENT.md` with frontmatter (`name`, `description`, `use: system`), an Agent in
  `templates/agent-<name>.yaml` that composes the crew's module and the agent's, and the line `<crew>-<name>: 30` in
  `prompts/order.yaml`. The chart renders the PromptModule from the file.
- In plain YAML: the Agent and a PromptModule with `spec.file: AGENT.md` and the labels `kubemoot.ai/layer: agent` and
  `kubemoot.ai/agent: <agent>`.

The agent composes only its own file. The base and archetype layers join its prompt as the operator merges them; see
[Prompt layers and the effective prompt](prompt-layers.md).

## A scheduling policy

A CrewSchedulingPolicy names the crew in `crewRef` and no archetype: the phases its rules name are checked against the
crew's CrewArchetype. **Edit Scheduling Needs** offers `mulling` and `triage`, the phases of `panel`, and any phase the
rules already name.
