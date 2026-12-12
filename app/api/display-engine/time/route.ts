import { NextResponse } from "next/server";

/**
 * Time Synchronization Service — returns the server's clock so every
 * display can compute an offset against its own local clock, independent
 * of whatever the device's system time happens to be set to.
 *
 * KF-003: explicitly uncacheable. The response carried no Cache-Control
 * header, so a proxy/CDN could legally serve a stored (and therefore
 * wrong) serverTime. This is a reference for timer alignment, not certified
 * absolute time.
 */
export async function GET() {
  return NextResponse.json({ serverTime: Date.now() }, { headers: { "Cache-Control": "no-store, max-age=0" } });
}
