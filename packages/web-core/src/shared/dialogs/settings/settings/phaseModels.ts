type Mode = 'native' | 'router';
export type PhaseModels = Record<
  string,
  Record<string, Partial<Record<Mode, string>>>
>;

// A switch of CLI or transport must never forward an incompatible identifier.
export function setPhaseModel(
  models: PhaseModels = {},
  phase: string,
  agent: string,
  mode: Mode,
  value: string
): PhaseModels {
  const next = { ...models };
  const agents = { ...next[phase] };
  const choices = { ...agents[agent] };
  if (value) choices[mode] = value;
  else delete choices[mode];
  if (choices.native || choices.router) agents[agent] = choices;
  else delete agents[agent];
  if (Object.keys(agents).length) next[phase] = agents;
  else delete next[phase];
  return next;
}
