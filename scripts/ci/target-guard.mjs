// Fail-closed check run before anything that creates accounts, deletes data or signs in during CI/E2E.
// It accepts exactly one kind of target: the throwaway local stack described by ci/supabase/config.toml.
// Nothing here makes a network request. There is deliberately no flag that switches a check off.

export const CI_STACK_ID = "kramflow-ci";
export const CI_API_PORT = "27321";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
// The `iss` claim of the keys the Supabase CLI signs for a local stack. Hosted keys carry `supabase` and a project ref.
const LOCAL_ISSUER = "supabase-demo";

export class UnsafeTargetError extends Error {
  constructor(reason) {
    super(`Refusing to run against this Supabase target: ${reason}. Only the local CI stack is allowed (see e2e/README.md).`);
    this.name = "UnsafeTargetError";
  }
}

function claims(token) {
  try {
    return JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function assertLocalKey(value, role, name) {
  if (!value) throw new UnsafeTargetError(`${name} is missing`);
  const c = claims(value);
  // The value itself is never put into a message.
  if (!c || c.iss !== LOCAL_ISSUER || c.role !== role || "ref" in c) throw new UnsafeTargetError(`${name} is not a local-stack ${role} key`);
}

export function assertLocalTarget(env) {
  if (env.KRAMFLOW_CI_STACK !== CI_STACK_ID) throw new UnsafeTargetError(`KRAMFLOW_CI_STACK is not "${CI_STACK_ID}"`);
  const raw = env.NEXT_PUBLIC_SUPABASE_URL;
  if (!raw) throw new UnsafeTargetError("NEXT_PUBLIC_SUPABASE_URL is missing");
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeTargetError("NEXT_PUBLIC_SUPABASE_URL is not a URL");
  }
  if (url.protocol !== "http:") throw new UnsafeTargetError("the URL is not plain http");
  if (!LOOPBACK.has(url.hostname)) throw new UnsafeTargetError("the URL host is not loopback");
  if (url.port !== CI_API_PORT) throw new UnsafeTargetError(`the URL port is not ${CI_API_PORT}`);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new UnsafeTargetError("the URL has extra parts");
  assertLocalKey(env.NEXT_PUBLIC_SUPABASE_ANON_KEY, "anon", "NEXT_PUBLIC_SUPABASE_ANON_KEY");
  assertLocalKey(env.SUPABASE_SERVICE_ROLE_KEY, "service_role", "SUPABASE_SERVICE_ROLE_KEY");
  return { url: url.origin, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY };
}
