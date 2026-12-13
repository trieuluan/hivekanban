export function backendDevScript(noWatch, running, port) {
  // The health endpoint cannot tell whether cargo-watch owns the server.
  if (noWatch && running) {
    throw new Error(
      `Backend already running on :${port}. Cannot verify watch mode. Stop the existing dev server when agents are idle, then retry electron:dev:nowatch.`,
    );
  }
  if (running) return null;
  return noWatch ? "backend:dev:nowatch" : "backend:dev:watch";
}
