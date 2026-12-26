<!-- release: 0.23.0 -->
Safe by Default, Runs Anywhere: CrewForge shows every Kubemoot kind, shows each agent's prompt as it is sent, and works with Kubemoot 0.99.

### Breaking changes
- CrewForge runs the kubectl plugin kmoot. Install `kubectl-kmoot` on your PATH and keep it up to date (`kubectl krew upgrade kmoot` for a krew install). Objects applied by the CLI under its old name show no origin.
- A Crew names its scheduling policy in `spec.schedulingPolicyRef`, and `crewRef` replaces `agentRef` in quality, catalog and gateway settings. Use Kubemoot 0.99 or later and update your manifests to match.
- RerankModel and the RAGSource `rerank` setting are gone from every view. Remove them from your manifests.

### New
- The crew tree covers every Kubemoot kind, including archetypes and recruitments, and the Crew opens its YAML like any other object.
- Prompt Layers lists each agent's prompt files in the order they are sent, with estimated tokens, filters and an effective prompt preview.
- Override and schema problems in prompt files show as warnings.
- New agents are written with markdown prompts, and Add Crew offers the cluster's CrewArchetypes.
- Errors offer Copy report and Open an issue. A report holds no token, kubeconfig path, server address or Secret.

### Fixed
- Renaming a crew moves its agent folders and prompt files, and puts them back if a move fails.
- New files no longer carry fields that Kubemoot 0.99 removed.
