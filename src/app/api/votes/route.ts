import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { NextResponse } from 'next/server'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(request: Request) {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const body = await request.json()
    const { target_type, target_id, value } = body

    if (!['thread', 'reply'].includes(target_type)) {
        return NextResponse.json({ error: 'Invalid target_type' }, { status: 400 })
    }
    if (typeof target_id !== 'string' || !UUID_RE.test(target_id)) {
        return NextResponse.json({ error: 'Invalid target_id' }, { status: 400 })
    }
    if (![1, -1].includes(value)) {
        return NextResponse.json({ error: 'Value must be 1 or -1' }, { status: 400 })
    }

    const adminSupabase = createAdminClient()

    // Check for existing vote
    const { data: existing } = await adminSupabase
        .from('votes')
        .select('id, value')
        .eq('user_id', user.id)
        .eq('target_type', target_type)
        .eq('target_id', target_id)
        .maybeSingle()

    if (existing) {
        if (existing.value === value) {
            // Same vote again → toggle off (delete)
            const { error } = await adminSupabase.from('votes').delete().eq('id', existing.id)
            if (error) return NextResponse.json({ error: 'Failed to update vote' }, { status: 500 })
            return NextResponse.json({ my_vote: 0 })
        } else {
            // Different value → update
            const { error } = await adminSupabase
                .from('votes')
                .update({ value })
                .eq('id', existing.id)
            if (error) return NextResponse.json({ error: 'Failed to update vote' }, { status: 500 })
            return NextResponse.json({ my_vote: value })
        }
    }

    // No existing vote → insert (unique constraint on (user_id, target_type, target_id) prevents duplicates)
    const { error } = await adminSupabase.from('votes').insert({
        user_id: user.id,
        target_type,
        target_id,
        value,
    })
    if (error) {
        if (error.code === '23505') {
            return NextResponse.json({ error: 'Vote already recorded' }, { status: 409 })
        }
        return NextResponse.json({ error: 'Failed to record vote' }, { status: 500 })
    }

    return NextResponse.json({ my_vote: value }, { status: 201 })
}
