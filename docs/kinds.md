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
| Policies | CrewSchedulingPolicy |
| Archetypes | CrewArchetype, MootArchetype |
| Notifications | NotificationSink |
| Recruitments | Recruitment |
| Fitness | CrewFitnessSuite, CrewFitness |
| Deployment | Crew, Moot, BusAccess, KubemootConfig |

Opening a row opens the object's page: its facts, its YAML and its JSON.

## Archetypes

The **Archetypes** group lists the CrewArchetype the crew runs on, then the MootArchetype of its Moot. The name is the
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
