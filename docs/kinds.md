# Every Kubemoot kind

CrewForge shows each Kubemoot kind, read-only where the operator owns it. A crew in **Moots** lists its objects in groups:

| Group | Kinds |
|-------|-------|
| Agents | Agent |
| Prompts | PromptModule |
| Skills | Skill |
| Models | Model, ModelServer |
| RAG Sources | RAGSource, EmbeddingModel, RerankModel |
| Tools | the MCP tools the agents enable, by MCPServer |
| Policies | CrewSchedulingPolicy, named by the crew in `spec.schedulingPolicyRef` |
| Archetypes | MootArchetype, CrewArchetype (order follows containment: Moot, Crew, Agent) |
| Notifications | NotificationSink |
| Recruitments | Recruitment |
| Fitness | CrewFitnessSuite, CrewFitness |
| Deployment | Moot, Crew, BusAccess, KubemootConfig |

Opening a row opens the object's page: its facts, its YAML and its JSON. Every kind is inspectable this way, read-only, in a
crew of a Moot and in a crew source; a test fails the build for a kind whose row has no page. A crew source lists every object
it declares, including a scheduling policy no Crew names and an archetype or ModelServer nothing refers to.

## Policies and crew links

A CrewSchedulingPolicy names no crew: the crew names it, in `spec.schedulingPolicyRef`. The **Policies** group of a crew
shows the policy it names, with the operator's `SchedulingPolicyResolved` message (a name that matches no policy shows as
missing), and the policy lists the crews that name it. A CrewArchetype page shows its default scheduling (`spec.scheduling`),
which a crew's own policy overrides.

An MCPQualityPolicy (`considering.crewRef`), an MCPCatalog (`crewRef`) and an MCPGateway (`metaTools.discovery.crewRef`) name
the crew the operator asks; their pages show it as "Evaluator crew" or "Discovery crew", and a quality policy shows the
operator's `EvaluatorReachable` condition.

## Archetypes

The **Archetypes** group lists the MootArchetype of the crew's Moot, then the CrewArchetype the crew runs on (order follows containment: Moot, Crew, Agent). The name is the
one the operator resolved (`status.archetype` of the Crew and of the Moot), else the one the object names in
`spec.archetype`. CrewForge never resolves an archetype itself.

A CrewArchetype page shows its description, its roles with their descriptions, its signals with their meanings, its
phases in order, the files the operator resolved (by role), whether it is valid, and its conditions, such as
`SignalsDeclared`. A MootArchetype page shows its description, its recruit limits, its files, its validity and its
conditions. A crew source (a chart in your workspace) lists the CrewArchetype its Crew names; the archetype is
installed outside the source.

## Recruitments

The **Recruitments** group lists the requests for help the crew made, or that formed it as a sub-crew. A page shows the
purpose, the phase the operator reached (`Pending`, `NeedsApproval`, `Seating`, `Ready`, `Retired`, `Promoted`,
`Refused`, `Failed`), the scope (a seat or a sub-crew), the agents it made, the approval and decision, and
`conversationEnded`, which is true once the conversation the help served ended. The operator makes Recruitments; CrewForge
never writes one.

## A kind with no view fails the build

A unit test reads the CRD fixture (`test/fixtures/kubemoot-crd-schemas.json`) and fails for a kind that has no group in
the tree, no kind facts, or no page. Add the kind to `KIND_GROUP` in `src/crew/groups.ts` and to the facts in
`src/crew/kindFacts.ts`.
