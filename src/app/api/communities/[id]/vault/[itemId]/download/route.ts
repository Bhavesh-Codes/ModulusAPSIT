import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import { getSignedUrlForR2, getSignedUrlForR2Download } from "@/lib/r2";

export async function GET(request: Request, context: { params: Promise<{ id: string, itemId: string }> }) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const resolvedParams = await context.params
    const { id: communityId, itemId } = resolvedParams
    const { searchParams } = new URL(request.url)
    const action = searchParams.get("action") ?? "view"

    // Any logged-in user may view or download shared files, member or not.

    const adminSupabase = createAdminClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )

    // Fetch the community vault item & linked vault item files using admin client
    const { data: sharedItem, error: fetchError } = await adminSupabase
      .from('community_vault_items')
      .select(`
        vault_item:vault_items (
          id,
          files ( r2_object_key, filename, mime_type )
        )
      `)
      .eq('id', itemId)
      .eq('community_id', communityId)
      .single()

    const vItem: any = Array.isArray(sharedItem?.vault_item) 
       ? sharedItem.vault_item[0] 
       : sharedItem?.vault_item

    const file: any = Array.isArray(vItem?.files) ? vItem.files[0] : vItem?.files

    if (fetchError || !sharedItem || !vItem || !file) {
      return NextResponse.json({ error: "File not found or missing physical data" }, { status: 404 })
    }

    let signedUrl: string
    if (action === "download") {
      signedUrl = await getSignedUrlForR2Download(file.r2_object_key, file.filename || "file", file.mime_type || undefined)
    } else {
      signedUrl = await getSignedUrlForR2(file.r2_object_key, file.filename || "file", file.mime_type || undefined)
    }

    if (searchParams.get("redirect") === "true") {
      return NextResponse.redirect(signedUrl, 307)
    }

    return NextResponse.json({ url: signedUrl })
  } catch (error: unknown) {
    console.error("Community Download GET error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
