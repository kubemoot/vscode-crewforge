<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/kubemoot/vscode-crewforge/main/.github/assets/kubemoot-horizontal-white-text.png">
  <img src=".github/assets/kubemoot-horizontal-color.png" alt="Kubemoot" height="64">
</picture>

# CrewForge for Kubemoot

[Kubemoot](https://kubemoot.org) runs teams of AI agents, called crews, on your Kubernetes
cluster, declared as ordinary resources. CrewForge is its VS Code extension: scaffold a crew,
edit it as code, deploy it, ask it questions, and test it. It is for developers who already
use `kubectl` and Helm.

A **crew** is a team of agents. A **Moot** is a shared home for crews, a project that owns its own space in the cluster.

[![Latest release](https://img.shields.io/github/v/release/kubemoot/vscode-crewforge?sort=semver)](https://github.com/kubemoot/vscode-crewforge/releases/latest) [![Build status](https://github.com/kubemoot/vscode-crewforge/actions/workflows/ci.yaml/badge.svg?branch=main)](https://github.com/kubemoot/vscode-crewforge/actions/workflows/ci.yaml?query=branch%3Amain) [![License: Apache 2.0](https://img.shields.io/github/license/kubemoot/vscode-crewforge)](https://github.com/kubemoot/vscode-crewforge/blob/main/LICENSE) [![OpenSSF Scorecard](https://img.shields.io/ossf-scorecard/github.com/kubemoot/vscode-crewforge?label=openssf%20scorecard)](https://scorecard.dev/viewer/?uri=github.com/kubemoot/vscode-crewforge) [![OpenSSF Best Practices](https://img.shields.io/cii/level/18225?label=openssf%20best%20practices)](https://www.bestpractices.dev/projects/18225)

![A CrewForge chat: the question is on the right, and the crew's answer is a numbered list of checks, with the agents that took part, the time, and how long it took.](docs/screenshots/chat-answer.png)

Ask a deployed crew a question and watch each agent work.

## What you need

- VS Code 1.95 or later.
- A Kubernetes cluster that runs the Kubemoot operator, and a `kubectl` context that
  reaches it. CrewForge reads your kubeconfig the way `kubectl` does. Browsing and chatting
  need only the kubeconfig.
- To create and deploy crews: the [`kubectl-kmoot` plugin](https://github.com/kubemoot/kmoot/releases) and `helm` on your PATH.
- Crews need a model server: Ollama on your machine, or a small model on the CPU in the cluster.
  The install guide covers both.

No cluster yet? `kubectl kmoot install` sets up Kubemoot on a local kind cluster. See
[Install with kmoot](https://kubemoot.org/docs/introduction/install/).

CrewForge writes only Kubemoot resources and Helm releases of them to the cluster.

## Your first crew

1. Click the Kubemoot mark (the round table) in the activity bar. **Moots** lists the Moots you may view.
2. Right-click a folder in the Explorer and choose **New Kubemoot Crew Here**. Pick the
   CrewArchetype the crew runs on (the cluster's list, `panel` unless you choose another). It scaffolds a
   small working crew that answers questions about what runs in their Moot, read-only, and names its
   archetype in `Crew.spec.archetype`. See [Create a crew and its agents](docs/creating-crews.md).
3. Choose **Deploy to Moot...** on the new crew in **Crew Sources** and pick a Moot.
4. Choose **Ask** on the deployed crew, type a question, and press Enter.

## Prompt layers

A crew's prompts are markdown files in layers: the Kubemoot base, the Moot archetype, the Moot,
the crew archetype (with the files of each agent's role), the crew, and each agent. The **Prompt Layers** view lists them by layer for each crew in your workspace and on the
cluster, shows which archetypes the operator reports for the crew, marks which file overrides a lower one, and opens an agent's **Effective prompt**, the
merged result with the file and layer of each part. The view opens on **As sent**: each agent's files in the order and the
groups a call sends them (the numbered system files, then the files of a turn, a tool or an answer), with estimated tokens and
a top line of what one call carries. **View** switches to By layer or Assembled system prompt, and **Filter** narrows the
files to the replaced ones, a name, or a use. Warnings in the editor flag an override
that changes placeholders or markers, an unknown `use`, and a `schema` that names an absent
file. See [Prompt layers and the effective prompt](docs/prompt-layers.md).

## Every Kubemoot kind

Each crew in **Moots** lists everything it is made of and runs on, a group for each kind: Agents, Prompts, Skills,
Models, RAG Sources, Tools, Policies (the one the crew names in `schedulingPolicyRef`), **Archetypes** (its Moot's MootArchetype and its CrewArchetype, with
roles, signals, phases and files), Notifications, **Recruitments** (each request for help, with its phase and whether its
conversation ended), Fitness, and Deployment (the Moot, bus access, and the operator's defaults). A test fails the
build when a Kubemoot kind has no view. See [Every Kubemoot kind](docs/kinds.md).

## When something fails

A failed read or apply says so in one line, with **Show Output** for the whole text. Every error also offers **Copy report**
and **Open an issue**. The report holds the message, a likely reason, the time, and the CrewForge, VS Code, Kubernetes and
Kubemoot operator versions it knows; it never holds a token, the kubeconfig's content, its path, the context name, the server
address or a Secret. **Open an issue** opens a new issue on the CrewForge repository with the report filled in, for you to read
and edit before you send it. A failed row in the Moots or Crew Sources view offers the same two commands in its right-click
menu, and the notice that a cluster cannot be reached offers Copy report.

## Learn more

The full documentation is on kubemoot.org:

- [CrewForge overview](https://kubemoot.org/docs/ecosystem/crewforge/)
- [Install and connect](https://kubemoot.org/docs/ecosystem/crewforge/install-and-connect/)
- [Develop a crew in VS Code](https://kubemoot.org/docs/ecosystem/crewforge/develop-a-crew/)
- [Views and dashboards](https://kubemoot.org/docs/ecosystem/crewforge/views-and-dashboards/)
- [Fitness from the editor](https://kubemoot.org/docs/ecosystem/crewforge/fitness/)
- [Settings and permissions](https://kubemoot.org/docs/ecosystem/crewforge/settings-and-permissions/)
- [Troubleshooting](https://kubemoot.org/docs/ecosystem/crewforge/troubleshooting/)

## Develop

To work on CrewForge itself, see [CONTRIBUTING](CONTRIBUTING.md).

## Community

Questions and ideas go to [GitHub Discussions](https://github.com/orgs/kubemoot/discussions). Contributing, support, security reporting, and releases are in the [Community section of kubemoot.org](https://kubemoot.org/docs/community/).

## License

Apache License 2.0. See [LICENSE](LICENSE).
