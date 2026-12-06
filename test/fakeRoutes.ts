/** Not a Kubernetes path: the fake API server answers it with every request it has had, so a test in VS Code can check what CrewForge asked for. */
export const REQUESTS_ROUTE = '/__fake/requests';

/** Not a Kubernetes path: a request here finishes the judge of the suite named after it (`<route>/<namespace>/<name>`), as the operator does when the judge is done. */
export const JUDGE_DONE_ROUTE = '/__fake/judge-done';
