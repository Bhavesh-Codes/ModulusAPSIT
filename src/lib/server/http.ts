import { NextResponse } from "next/server"
import { HttpError } from "@/lib/server/access"

export function errorResponse(e: unknown) {
  if (e instanceof HttpError) {
    return NextResponse.json({ error: e.message || "Request failed" }, { status: e.status })
  }
  console.error("Unhandled API error:", e)
  return NextResponse.json({ error: "Internal server error" }, { status: 500 })
}
