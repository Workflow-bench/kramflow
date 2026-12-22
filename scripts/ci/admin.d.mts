type Env = Record<string, string | undefined>;
export function createAccount(env: Env, account: { email: string; password: string }, fetchImpl?: typeof fetch): Promise<string>;
export function eventOwner(env: Env, eventId: string, fetchImpl?: typeof fetch): Promise<{ id: string; name: string; owner_id: string } | null>;
export function accountId(env: Env, email: string, fetchImpl?: typeof fetch): Promise<string | null>;
export function deleteFixtureEvent(env: Env, eventId: string, ownerId: string, fetchImpl?: typeof fetch): Promise<number>;
export function opsRecords(env: Env, eventId: string, fetchImpl?: typeof fetch): Promise<{ id: string; kind: string; state: string | null; data: Record<string, unknown>; created_by: string | null }[]>;
export function deleteAccount(env: Env, userId: string, fetchImpl?: typeof fetch): Promise<number>;

export function programRows(env: Record<string, string | undefined>, eventId: string, fetchImpl?: typeof fetch): Promise<{ id: string; name: string; session_id: string; sort_order: number; version: number }[]>;
export function programContacts(env: Record<string, string | undefined>, eventId: string, fetchImpl?: typeof fetch): Promise<{ program_id: string; presenter_contact: string }[]>;
export function addCollaborator(env: Env, eventId: string, userId: string, email: string, role: "viewer" | "editor", fetchImpl?: typeof fetch, status?: "accepted" | "pending"): Promise<number>;
export function trashEntries(env: Env, eventId: string, fetchImpl?: typeof fetch): Promise<{ id: string; program_id: string; session_id: string | null; snapshot: Record<string, unknown>; restored_at: string | null }[]>;
export function programRowsFull(env: Env, eventId: string, fetchImpl?: typeof fetch): Promise<Record<string, unknown>[]>;
export function eventHistoryText(env: Env, eventId: string, fetchImpl?: typeof fetch): Promise<string>;
export function signInForToken(env: Env, email: string, password: string, fetchImpl?: typeof fetch): Promise<string>;
export function restAs(env: Env, token: string | null, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown, fetchImpl?: typeof fetch): Promise<{ status: number; rows: Record<string, unknown>[]; text: string }>;
export function insertProgramRow(env: Env, row: { id: string; eventId: string; sessionId: string; name: string; presenterContact?: string }, fetchImpl?: typeof fetch): Promise<number>;
