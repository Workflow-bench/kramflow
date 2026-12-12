import { NextResponse } from "next/server";
import { supabaseServer } from "@/lib/supabase/server";

// Ordinary sign-out: ends THIS browser session only. The scope is explicit ("local"): the sign-in service's default for signOut() with no options is "global", which would also end the account's sessions in other browsers,
// on other devices and on Remote screens. Tabs and windows of this browser share the session, so they are signed out too. "Sign out everywhere" is a separate, confirmed action (/api/auth/logout-all).
export async function POST() {
  const supabase = await supabaseServer();
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) {
    console.error(error);
    return NextResponse.json({ ok: false, error: "Could not sign out. Try again." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.json({ ok: true, scope: "local" }, { headers: { "Cache-Control": "no-store" } });
}
