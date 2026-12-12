import "server-only";

type DbError = { code?: string; message?: string } | null | undefined;

/** A table the prepared migration would create does not exist yet. */
export function missingTable(error: DbError): boolean {
  if (!error) return false;
  return error.code === "42P01" || error.code === "PGRST205" || /could not find the table|relation .* does not exist/i.test(error.message ?? "");
}

/** A column the prepared migration would add does not exist yet. */
export function missingColumn(error: DbError): boolean {
  if (!error) return false;
  return error.code === "42703" || error.code === "PGRST204" || /column .* does not exist|could not find the .* column/i.test(error.message ?? "");
}

/** Either: the feature is "not enabled on this database yet". */
export function notEnabled(error: DbError): boolean {
  return missingTable(error) || missingColumn(error);
}

export const NOT_ENABLED_MESSAGE = "This isn't enabled on this database yet.";

/** A stored function the prepared migration would create is not installed (PostgREST PGRST202, Postgres 42883). */
export function missingFunction(error: DbError): boolean {
  if (!error) return false;
  return error.code === "PGRST202" || error.code === "42883" || /could not find the function|function .* does not exist/i.test(error.message ?? "");
}
