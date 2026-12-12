import "server-only";
/** The webhook secrets for a connector, from the server's environment by reference: current and (during rotation) previous. Never stored, never returned, never logged. */
export function connectorSecrets(secretRef: string | null): string[] {
  if (!secretRef) return [];
  return [process.env[`KRAMFLOW_CONNECTOR_${secretRef}`], process.env[`KRAMFLOW_CONNECTOR_${secretRef}_PREVIOUS`]].filter((s): s is string => !!s);
}
