import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getSignedUrlForR2 } from '@/lib/r2'
import { NextResponse } from 'next/server'

export async function GET(
    _req: Request,
    context: { params: Promise<{ fileId: string }> }
) {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { fileId } = await context.params
    const adminSupabase = createAdminClient()

    const { data: file, error } = await adminSupabase
        .from('files')
        .select('id, owner_id, r2_object_key, filename, mime_type')
        .eq('id', fileId)
        .maybeSingle()

    if (error || !file) return NextResponse.json({ error: 'File not found' }, { status: 404 })

    if (file.owner_id !== user.id) {
        const { data: sharedItems } = await adminSupabase
            .from('vault_items')
            .select('id, community_vault_items!inner(id)')
            .eq('file_id', file.id)
            .limit(1)

        if (!sharedItems || sharedItems.length === 0) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        }
    }

    const url = await getSignedUrlForR2(
        file.r2_object_key,
        file.filename || 'file',
        file.mime_type || undefined
    )
    return NextResponse.json({ url })
}
