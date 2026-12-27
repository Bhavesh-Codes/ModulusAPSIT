import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"

function getAllowedDownloadHosts(): Set<string> {
  const hosts = new Set<string>()
  const accountId = process.env.R2_ACCOUNT_ID?.trim()
  if (accountId) {
    hosts.add(`${accountId}.r2.cloudflarestorage.com`)
  }
  const r2Endpoint = process.env.R2_PUBLIC_ENDPOINT?.trim()
  if (r2Endpoint) {
    try {
      hosts.add(new URL(r2Endpoint).hostname.toLowerCase())
    } catch {
      /* ignore invalid env */
    }
  }
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
  if (supabaseUrl) {
    try {
      hosts.add(new URL(supabaseUrl).hostname.toLowerCase())
    } catch {
      /* ignore invalid env */
    }
  }
  return hosts
}

export async function GET(request: Request) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const fileUrl = searchParams.get("url")
    const filename = searchParams.get("filename") || "download"

    if (!fileUrl) {
      return NextResponse.json({ error: "Missing url parameter" }, { status: 400 })
    }

    let parsedUrl: URL
    try {
      parsedUrl = new URL(fileUrl)
    } catch {
      return NextResponse.json({ error: "Invalid url parameter" }, { status: 400 })
    }

    const allowedHosts = getAllowedDownloadHosts()
    if (
      parsedUrl.protocol !== "https:" ||
      parsedUrl.username !== "" ||
      parsedUrl.password !== "" ||
      !allowedHosts.has(parsedUrl.hostname.toLowerCase())
    ) {
      return NextResponse.json({ error: "URL host or protocol not allowed" }, { status: 400 })
    }

    // Fetch upstream file from allowlisted storage origin without following redirects
    const upstreamRes = await fetch(parsedUrl.toString(), { redirect: "error" })
    if (!upstreamRes.ok) {
      return NextResponse.json({ error: "Failed to fetch file from storage" }, { status: upstreamRes.status })
    }

    const contentType = upstreamRes.headers.get("content-type") || "application/octet-stream"
    const asciiFallback = filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_")
    const rfc5987Encoded = encodeURIComponent(filename)
      .replace(/'/g, "%27")
      .replace(/\(/g, "%28")
      .replace(/\)/g, "%29")

    const disposition = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${rfc5987Encoded}`

    return new Response(upstreamRes.body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": disposition,
        "X-Content-Type-Options": "nosniff",
      },
    })
  } catch (error: unknown) {
    console.error("Download proxy error:", error)
    return NextResponse.json({ error: "Download failed" }, { status: 500 })
  }
}
