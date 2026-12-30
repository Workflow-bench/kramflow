// Every auth-admin and service-role request made by CI/E2E goes through here, so every one is guarded.
import { assertLocalTarget } from "./target-guard.mjs";

async function call(env, fetchImpl, method, path, body) {
  const { url, serviceKey } = assertLocalTarget(env); // before the request, every time
  const res = await fetchImpl(`${url}${path}`, {
    method,
    redirect: "error",
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json", Prefer: "return=representation" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path.split("?")[0]} -> ${res.status}`); // never echo the response: it can hold credentials
  return json;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuid(v) {
  if (!UUID.test(String(v))) throw new Error("not an id");
  return v;
}

export async function createAccount(env, { email, password }, fetchImpl = fetch) {
  const user = await call(env, fetchImpl, "POST", "/auth/v1/admin/users", { email, password, email_confirm: true, user_metadata: { name: "E2E Test Operator" } });
  return uuid(user.id);
}

export async function eventOwner(env, eventId, fetchImpl = fetch) {
  const rows = await call(env, fetchImpl, "GET", `/rest/v1/events?id=eq.${uuid(eventId)}&select=id,name,owner_id`);
  return rows[0] ?? null;
}

export async function accountId(env, email, fetchImpl = fetch) {
  const data = await call(env, fetchImpl, "GET", "/auth/v1/admin/users?per_page=1000");
  return data.users.find((u) => u.email?.toLowerCase() === email.toLowerCase())?.id ?? null;
}

/** Deletes one fixture event by its exact id, and only if that account owns it. There is no "delete everything" helper. */
export async function deleteFixtureEvent(env, eventId, ownerId, fetchImpl = fetch) {
  const rows = await call(env, fetchImpl, "DELETE", `/rest/v1/events?id=eq.${uuid(eventId)}&owner_id=eq.${uuid(ownerId)}`);
  return rows.length;
}

/** The Coordinate records of one fixture event, read with the service role (a count of what is really stored). Guarded like every other call here. */
export async function opsRecords(env, eventId, fetchImpl = fetch) {
  return call(env, fetchImpl, "GET", `/rest/v1/ops_records?event_id=eq.${uuid(eventId)}&select=id,kind,state,data,created_by&order=created_at.asc`);
}

/** The cue rows of one fixture event, read with the service role (what is really stored). */
export async function programRows(env, eventId, fetchImpl = fetch) {
  return call(env, fetchImpl, "GET", `/rest/v1/programs?event_id=eq.${uuid(eventId)}&select=id,name,session_id,sort_order,version&order=sort_order.asc`);
}

/** The restricted presenter-contact rows of one fixture event (program_contacts has no policy for ordinary readers of other events). */
export async function programContacts(env, eventId, fetchImpl = fetch) {
  return call(env, fetchImpl, "GET", `/rest/v1/program_contacts?event_id=eq.${uuid(eventId)}&select=program_id,presenter_contact`);
}

/** Deletes one fixture account by its exact id (the second account a test created itself). */
export async function deleteAccount(env, userId, fetchImpl = fetch) {
  const { url, serviceKey } = assertLocalTarget(env);
  const res = await fetchImpl(`${url}/auth/v1/admin/users/${uuid(userId)}`, { method: "DELETE", redirect: "error", headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } });
  return res.ok ? 1 : 0;
}

/** Makes an existing fixture account a member of one fixture event with the given role ("viewer" or "editor"). Rows go away with the event or the account (cascade). */
export async function addCollaborator(env, eventId, userId, email, role, fetchImpl = fetch, status = "accepted") {
  if (role !== "viewer" && role !== "editor") throw new Error("not a role");
  if (status !== "accepted" && status !== "pending") throw new Error("not a status");
  const rows = await call(env, fetchImpl, "POST", "/rest/v1/event_collaborators", { event_id: uuid(eventId), user_id: uuid(userId), role, status, invited_email: String(email) });
  return rows.length;
}

/** The Deleted-cues entries of one fixture event (what is really stored, snapshot included), read with the service role. */
export async function trashEntries(env, eventId, fetchImpl = fetch) {
  return call(env, fetchImpl, "GET", `/rest/v1/program_trash?event_id=eq.${uuid(eventId)}&select=id,program_id,session_id,snapshot,restored_at&order=deleted_at.asc`);
}

/** Full cue rows of one fixture event (every column, including the presenter_contact column, which is null once the restricted table exists). */
export async function programRowsFull(env, eventId, fetchImpl = fetch) {
  return call(env, fetchImpl, "GET", `/rest/v1/programs?event_id=eq.${uuid(eventId)}&select=*&order=sort_order.asc`);
}

/** Everything the event wrote into its history and activity log, as one string (so a test can prove a value never appears in it). Service role, guarded. */
export async function eventHistoryText(env, eventId, fetchImpl = fetch) {
  const id = uuid(eventId);
  const history = await call(env, fetchImpl, "GET", `/rest/v1/object_history?event_id=eq.${id}&select=*`);
  const activity = await call(env, fetchImpl, "GET", `/rest/v1/activity_log?event_id=eq.${id}&select=*`);
  return JSON.stringify({ history, activity });
}

/** A REAL authenticated session: signs a fixture account in with its password against the local stack's auth service and returns its access token (a user JWT). The token is only ever passed to readAs/writeAs below. */
export async function signInForToken(env, email, password, fetchImpl = fetch) {
  const { url } = assertLocalTarget(env);
  const res = await fetchImpl(`${url}/auth/v1/token?grant_type=password`, { method: "POST", redirect: "error", headers: { apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.access_token) throw new Error(`sign-in -> ${res.status}`); // never echo the response
  return json.access_token;
}

/**
 * Talks to the database the way a browser with the public anon key does: PostgREST, the anon key as apikey and, when a token is given, that user's JWT as the bearer. Row-level security is therefore decided by the
 * real policies for that real user (token = null is the anonymous role). Returns the status and the rows (an RLS-hidden row is simply not returned; a forbidden table or write is a 401/403).
 */
export async function restAs(env, token, method, path, body, fetchImpl = fetch) {
  const { url } = assertLocalTarget(env);
  const res = await fetchImpl(`${url}/rest/v1/${path}`, {
    method,
    redirect: "error",
    headers: { apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY, Authorization: `Bearer ${token ?? env.NEXT_PUBLIC_SUPABASE_ANON_KEY}`, "Content-Type": "application/json", Prefer: "return=representation" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, rows: Array.isArray(json) ? json : [], text: JSON.stringify(json) };
}

/** Inserts a cue row into one fixture event with the service role (the way a second writer or an earlier release could), so a test can set up an occupied cue id. Only an id, event, session and name are accepted. */
export async function insertProgramRow(env, { id, eventId, sessionId, name, presenterContact }, fetchImpl = fetch) {
  const rows = await call(env, fetchImpl, "POST", "/rest/v1/programs", { id: uuid(id), event_id: uuid(eventId), session_id: String(sessionId), name: String(name), sort_order: 999, ...(presenterContact ? { presenter_contact: String(presenterContact) } : {}) });
  return rows.length;
}

/** The run rows of one fixture event (every run, any state), service role. What is really stored. */
export async function runsOf(env, eventId, fetchImpl = fetch) {
  return call(env, fetchImpl, "GET", `/rest/v1/runs?event_id=eq.${uuid(eventId)}&select=id,show_id,kind,state,started_at,ended_at&order=started_at.asc,id.asc`);
}

/** The execution-log rows (run_events) of one fixture event in the order they were written, service role. */
export async function runEventsOf(env, eventId, fetchImpl = fetch) {
  return call(env, fetchImpl, "GET", `/rest/v1/run_events?event_id=eq.${uuid(eventId)}&select=id,seq,run_id,kind,action,program_id,occurrence_id,command_id,detail,prior_state,result_state&order=seq.asc`);
}

/** The live_state row of one fixture event (position, hold, cue times), service role. */
export async function liveStateOf(env, eventId, fetchImpl = fetch) {
  const rows = await call(env, fetchImpl, "GET", `/rest/v1/live_state?event_id=eq.${uuid(eventId)}&select=*`);
  return rows[0] ?? null;
}
