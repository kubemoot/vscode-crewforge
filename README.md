<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/kubemoot/vscode-crewforge/main/.github/assets/kubemoot-horizontal-white-text.png">
  <img src=".github/assets/kubemoot-horizontal-color.png" alt="Kubemoot" height="64">
</picture>

# CrewForge for Kubemoot

[![Latest release](https://img.shields.io/github/v/release/kubemoot/vscode-crewforge?sort=semver)](https://github.com/kubemoot/vscode-crewforge/releases/latest) [![Build status](https://github.com/kubemoot/vscode-crewforge/actions/workflows/ci.yaml/badge.svg?branch=main)](https://github.com/kubemoot/vscode-crewforge/actions/workflows/ci.yaml?query=branch%3Amain) [![License: Apache 2.0](https://img.shields.io/github/license/kubemoot/vscode-crewforge)](https://github.com/kubemoot/vscode-crewforge/blob/main/LICENSE) [![OpenSSF Scorecard](https://img.shields.io/ossf-scorecard/github.com/kubemoot/vscode-crewforge?label=openssf%20scorecard)](https://scorecard.dev/viewer/?uri=github.com/kubemoot/vscode-crewforge)

CrewForge is a VS Code extension for building and running [Kubemoot](https://kubemoot.org)
crews: create a crew, edit it as code, deploy it, ask it a question, and run its fitness
scenarios without leaving the editor.

![The Kubemoot view in VS Code: Moots lists the Help Desk crew with its agents, prompts, MCP servers, tools, and policies, and Crew Sources lists its chart in the workspace, deployed and in sync.](docs/screenshots/views.png)

## What you need

- VS Code 1.95 or later.
- A Kubernetes cluster that runs the Kubemoot operator, and a `kubectl` context that
  reaches it. CrewForge reads your kubeconfig the way `kubectl` does.
- To create and deploy crews: [`kmctl`](https://github.com/kubemoot/kmctl/releases) and `helm` on your PATH.

## Your first crew

1. Click the Kubemoot mark (the round table) in the activity bar. **Moots** lists the Moots you may view.
2. Right-click a folder in the Explorer and choose **New Kubemoot Crew Here**. Then choose
   **Deploy to Moot...** on the new crew in **Crew Sources** and pick a Moot.
3. Choose **Ask** on the deployed crew, type a question, and press Enter.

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
