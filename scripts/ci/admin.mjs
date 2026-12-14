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
