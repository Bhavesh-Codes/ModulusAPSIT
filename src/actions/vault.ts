"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { deleteFileFromR2 } from "@/lib/r2"

async function requireUser(supabase: any) {
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) throw new Error("Unauthorized")
  return user
}

// ─── Personal Vault: Folders ──────────────────────────────────────────────────

export async function createVaultFolder(name: string, parentId: string | null) {
  const supabase = await createClient()
  const user = await requireUser(supabase)

  if (!name?.trim()) throw new Error("Folder name is required")

  if (parentId) {
    const { data: parent, error: parentError } = await supabase
      .from("folders")
      .select("id")
      .eq("id", parentId)
      .eq("owner_id", user.id)
      .eq("scope", "vault")
      .single()

    if (parentError || !parent) throw new Error("Parent folder not found or access denied")
  }

  const { data, error } = await supabase
    .from("folders")
    .insert({ owner_id: user.id, name: name.trim(), parent_id: parentId ?? null, scope: "vault" })
    .select()
    .single()

  if (error) throw new Error("Failed to create folder")

  revalidatePath("/vault")
  return data
}

export async function updateVaultFolder(
  folderId: string,
  updates: { name?: string; parent_id?: string | null }
) {
  const supabase = await createClient()
  const user = await requireUser(supabase)

  if (!updates.name && updates.parent_id === undefined) {
    throw new Error("Nothing to update. Provide name or parent_id.")
  }

  const { data: folder, error: fetchError } = await supabase
    .from("folders")
    .select("id")
    .eq("id", folderId)
    .eq("owner_id", user.id)
    .eq("scope", "vault")
    .single()

  if (fetchError || !folder) throw new Error("Folder not found or access denied")

  const payload: Record<string, any> = {}
  if (updates.name) payload.name = updates.name.trim()
  if (updates.parent_id !== undefined) {
    if (updates.parent_id !== null) {
      if (updates.parent_id === folderId) {
        throw new Error("Cannot move a folder into itself.")
      }
      const { data: targetParent, error: parentError } = await supabase
        .from("folders")
        .select("id, parent_id")
        .eq("id", updates.parent_id)
        .eq("owner_id", user.id)
        .eq("scope", "vault")
        .maybeSingle()
      if (parentError || !targetParent) {
        throw new Error("Target parent folder not found or access denied")
      }
      // Walk ancestors to prevent circular folder hierarchies
      let cursor: string | null = targetParent.parent_id
      for (let i = 0; i < 50 && cursor; i++) {
        if (cursor === folderId) {
          throw new Error("Cannot move a folder into one of its descendants.")
        }
        const { data: ancestor } = await supabase
          .from("folders")
          .select("parent_id")
          .eq("id", cursor)
          .eq("owner_id", user.id)
          .eq("scope", "vault")
          .maybeSingle()
        cursor = ancestor?.parent_id ?? null
      }
    }
    payload.parent_id = updates.parent_id
  }

  const { error: updateError } = await supabase.from("folders").update(payload).eq("id", folderId)
  if (updateError) throw new Error("Failed to update folder")

  revalidatePath("/vault")
  return { success: true }
}

export async function deleteVaultFolder(folderId: string) {
  const supabase = await createClient()
  const user = await requireUser(supabase)

  const { data: folder, error: fetchError } = await supabase
    .from("folders")
    .select("id")
    .eq("id", folderId)
    .eq("owner_id", user.id)
    .eq("scope", "vault")
    .single()

  if (fetchError || !folder) throw new Error("Folder not found or access denied")

  // Rule: deleting a folder moves its files and sub-folders to root, rather than cascading.
  // Run both updates in parallel to cut DB round-trip latency
  const [itemsUpdateRes, foldersUpdateRes] = await Promise.all([
    supabase
      .from("vault_items")
      .update({ folder_id: null })
      .eq("folder_id", folderId),
    supabase
      .from("folders")
      .update({ parent_id: null })
      .eq("parent_id", folderId),
  ])
  if (itemsUpdateRes.error) throw new Error("Failed to move child items to root. Deletion aborted.")
  if (foldersUpdateRes.error) throw new Error("Failed to move sub-folders to root. Deletion aborted.")

  const { error: deleteError } = await supabase.from("folders").delete().eq("id", folderId)
  if (deleteError) throw new Error("Failed to delete folder")

  revalidatePath("/vault")
  return { success: true }
}

// ─── Personal Vault: Items ────────────────────────────────────────────────────

export async function deleteVaultItem(itemId: string) {
  const supabase = await createClient()
  const user = await requireUser(supabase)

  // Single query: fetch vault item + linked file info
  const { data: vaultItem, error: fetchError } = await supabase
    .from("vault_items")
    .select("*, files(id, r2_object_key, size_bytes)")
    .eq("id", itemId)
    .eq("owner_id", user.id)
    .single()

  if (fetchError || !vaultItem) throw new Error("File not found or access denied")

  const fileRecord = vaultItem.files

  if (fileRecord?.r2_object_key) {
    // Atomically delete the file record first so concurrent requests cannot double-decrement
    const { data: deletedFile, error: fileDeleteError } = await supabase
      .from("files")
      .delete()
      .eq("id", fileRecord.id)
      .eq("owner_id", user.id)
      .select("id")
      .maybeSingle()

    if (fileDeleteError) throw new Error("Failed to delete file record")
    if (!deletedFile) {
      revalidatePath("/vault")
      return { success: true }
    }

    await deleteFileFromR2(fileRecord.r2_object_key).catch((r2Error) => {
      // Don't block on R2 errors — the DB record is already deleted
      console.error("Failed to delete file from R2:", r2Error)
    })

    // Atomically decrement quota via admin client
    if (fileRecord.size_bytes) {
      const admin = createAdminClient()
      const { error: rpcError } = await admin.rpc("decrement_storage", {
        p_user_id: user.id,
        p_bytes: fileRecord.size_bytes,
      })
      if (rpcError) {
        console.error("Failed to decrement storage quota:", rpcError)
      }
    }
  } else {
    await supabase.from("vault_items").delete().eq("id", itemId).eq("owner_id", user.id)
  }

  revalidatePath("/vault")
  return { success: true }
}

export async function updateVaultItem(
  itemId: string,
  updates: { filename?: string; tags?: string[]; folder_id?: string | null }
) {
  const supabase = await createClient()
  const user = await requireUser(supabase)

  if (!updates.filename && updates.tags === undefined && updates.folder_id === undefined) {
    throw new Error("Nothing to update.")
  }

  const { data: vaultItem, error: fetchError } = await supabase
    .from("vault_items")
    .select("id, file_id, owner_id")
    .eq("id", itemId)
    .eq("owner_id", user.id)
    .single()

  if (fetchError || !vaultItem) throw new Error("Item not found or access denied")

  if (updates.filename && vaultItem.file_id) {
    const admin = createAdminClient()
    const { error: fileUpdateError } = await admin
      .from("files")
      .update({ filename: updates.filename.trim() })
      .eq("id", vaultItem.file_id)
      .eq("owner_id", user.id)
    if (fileUpdateError) throw new Error("Failed to update filename")
  }

  if (updates.tags !== undefined) {
    const { error: tagsUpdateError } = await supabase
      .from("vault_items")
      .update({ tags: updates.tags })
      .eq("id", itemId)
    if (tagsUpdateError) throw new Error("Failed to update tags")
  }

  if (updates.folder_id !== undefined) {
    if (updates.folder_id !== null) {
      const { data: targetFolder, error: targetFolderErr } = await supabase
        .from("folders")
        .select("id")
        .eq("id", updates.folder_id)
        .eq("owner_id", user.id)
        .eq("scope", "vault")
        .maybeSingle()
      if (targetFolderErr || !targetFolder) {
        throw new Error("Target folder not found or access denied")
      }
    }
    const { error: folderUpdateError } = await supabase
      .from("vault_items")
      .update({ folder_id: updates.folder_id })
      .eq("id", itemId)
    if (folderUpdateError) throw new Error("Failed to move file")
  }

  revalidatePath("/vault")
  return { success: true }
}

export async function createVaultLink(input: {
  title: string
  url: string
  tags?: string[]
  folder_id?: string | null
}) {
  const supabase = await createClient()
  const user = await requireUser(supabase)

  const title = input.title?.trim()
  const url = input.url?.trim()

  if (!title) throw new Error("Title is required.")
  if (!url) throw new Error("URL is required.")
  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  } catch {
    throw new Error("Invalid URL format.")
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("Only http and https URLs are allowed.")
  }

  if (input.folder_id) {
    const { data: targetFolder, error: targetFolderErr } = await supabase
      .from("folders")
      .select("id")
      .eq("id", input.folder_id)
      .eq("owner_id", user.id)
      .eq("scope", "vault")
      .maybeSingle()
    if (targetFolderErr || !targetFolder) {
      throw new Error("Target folder not found or access denied")
    }
  }

  const { data, error } = await supabase
    .from("vault_items")
    .insert({
      owner_id: user.id,
      item_type: "link",
      title,
      url,
      is_private: true,
      ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
      ...(input.folder_id ? { folder_id: input.folder_id } : {}),
    })
    .select()
    .single()

  if (error) throw new Error("Failed to save link to vault.")

  revalidatePath("/vault")
  return data
}
