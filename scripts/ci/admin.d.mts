type Env = Record<string, string | undefined>;
export function createAccount(env: Env, account: { email: string; password: string }, fetchImpl?: typeof fetch): Promise<string>;
export function eventOwner(env: Env, eventId: string, fetchImpl?: typeof fetch): Promise<{ id: string; name: string; owner_id: string } | null>;
export function accountId(env: Env, email: string, fetchImpl?: typeof fetch): Promise<string | null>;
export function deleteFixtureEvent(env: Env, eventId: string, ownerId: string, fetchImpl?: typeof fetch): Promise<number>;
export function opsRecords(env: Env, eventId: string, fetchImpl?: typeof fetch): Promise<{ id: string; kind: string; state: string | null; data: Record<string, unknown>; created_by: string | null }[]>;
export function deleteAccount(env: Env, userId: string, fetchImpl?: typeof fetch): Promise<number>;
