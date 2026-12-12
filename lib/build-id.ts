/** The build this code was shipped as. A display sends it with its heartbeat; the fleet page compares it with its own. "dev" when none was set: never guessed. */
export const BUILD_ID: string = (process.env.NEXT_PUBLIC_BUILD_ID ?? "dev").slice(0, 40);
