# Create a crew and its agents

CrewForge creates crews and agents in the form Kubemoot 0.99 reads. It writes manifests only: the operator owns the Moot's space, the Jobs and the lifecycle.

## A new crew

**Add Crew** runs `kubectl kmoot crew init` with the name, the display name and the folder you give.
It also asks for the **CrewArchetype** the crew runs on: how its agents work together (roles, phases, signals). The
page lists the CrewArchetypes of the cluster you are connected to and chooses `panel`, the one the operator installs.
When the cluster cannot be read, the field is text and keeps `panel`. The crew names the archetype in `Crew.spec.archetype`.

`kubectl kmoot crew init` has two flags that look alike:

- `--template kubernetes-reader|coordinator` picks the shape of the scaffold. CrewForge passes `kubernetes-reader`, a coordinator and one specialist.
- `--archetype NAME` names the CrewArchetype. CrewForge passes the one you chose.

CrewForge needs a kmoot whose `crew init` has `--template`. When the help lacks it, Create is refused before kmoot runs,
with the instruction to update it: `kubectl krew upgrade kmoot`.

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

A CrewSchedulingPolicy names no crew and no archetype. A Crew names the policy it uses in `spec.schedulingPolicyRef`, so
any number of crews of one Moot share a policy, and a policy a crew does not name is not used by it. **Add
CrewSchedulingPolicy** writes the policy and sets `schedulingPolicyRef` in the Crew's file; when it cannot edit that file
(a Helm action wraps the Crew's `spec`, or the entry spans lines) it says which line to add. A crew that names none uses the
default scheduling of its CrewArchetype (`spec.scheduling`), else the install's default. The phases a policy's rules name are
checked against the crew's CrewArchetype. **Edit Scheduling Needs** edits the policy the crew names, offers `mulling` and
`triage`, the phases of `panel`, and any phase the rules already name.

The Crew's side shows the link: a crew lists the policy it names under Policies (with the operator's
`SchedulingPolicyResolved` message), and the policy lists the crews that name it. A crew source lists every policy it declares,
named or not.

The Kubemoot release that makes `schedulingPolicyRef` replaces `CrewSchedulingPolicy.spec.crewRef`, and the one that makes
`crewRef` on MCPQualityPolicy (`considering`), MCPCatalog and MCPGateway (`metaTools.discovery`) replaces `agentRef` and
`agentEndpoint`, are the releases this CrewForge release goes with: CrewForge reads the schemas of the cluster it is connected
to, so older operators keep the old fields and CrewForge flags the fields they do not define.
