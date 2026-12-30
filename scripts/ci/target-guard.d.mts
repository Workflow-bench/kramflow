export const CI_STACK_ID: string;
export const CI_API_PORT: string;
export class UnsafeTargetError extends Error {}
export function assertLocalTarget(env: Record<string, string | undefined>): { url: string; serviceKey: string };
