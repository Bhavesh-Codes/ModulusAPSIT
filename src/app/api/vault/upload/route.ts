import { NextResponse } from "next/server";
import { uploadFileToR2, deleteFileFromR2, resolveMimeType } from "@/lib/r2";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

const MAX_FILE_SIZE = 4 * 1024 * 1024; // 4 MB limit
const MAX_STORAGE = 500 * 1024 * 1024; // 500 MB

export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const admin = createAdminClient();

    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const customFilename = (formData.get("filename") as string | null)?.trim() || null;

    // Parse tags JSON array sent by the client (e.g. '["lecture","notes"]')
    let initialTags: string[] = [];
    const tagsRaw = formData.get("tags") as string | null;
    if (tagsRaw) {
      try {
        const parsedTags = JSON.parse(tagsRaw);
        if (Array.isArray(parsedTags)) {
          initialTags = parsedTags.filter((t): t is string => typeof t === "string").slice(0, 20);
        }
      } catch {
        /* ignore bad JSON */
      }
    }

    // SHA-256 of the file, computed in the browser (used to spot duplicate shares)
    const hashRaw = (formData.get("content_hash") as string | null)?.trim().toLowerCase() || null;
    const contentHash = hashRaw && /^[a-f0-9]{64}$/.test(hashRaw) ? hashRaw : null;

    // Optional folder_id — null means root
    const folderId = (formData.get("folder_id") as string | null)?.trim() || null;

    if (!file) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }

    if (file.size <= 0 || file.size > MAX_FILE_SIZE) {
      return NextResponse.json(
        { error: "File must be between 1 byte and 4MB." },
        { status: 400 }
      );
    }

    // Verify folder_id ownership and scope if provided
    if (folderId) {
      const { data: folder, error: folderError } = await admin
        .from("folders")
        .select("id")
        .eq("id", folderId)
        .eq("owner_id", user.id)
        .eq("scope", "vault")
        .maybeSingle();

      if (folderError || !folder) {
        return NextResponse.json({ error: "Target folder not found." }, { status: 404 });
      }
    }

    // 1. Atomic Quota Reservation before uploading to R2
    const { data: reserved, error: reserveError } = await admin.rpc("reserve_storage", {
      p_user_id: user.id,
      p_bytes: file.size,
      p_max_bytes: MAX_STORAGE,
    });

    if (reserveError) {
      console.error("Quota reservation error:", reserveError);
      return NextResponse.json({ error: "Failed to verify storage quota." }, { status: 500 });
    }
    if (!reserved) {
      return NextResponse.json(
        { error: "Upload would exceed your 500MB storage quota." },
        { status: 400 }
      );
    }

    // 2. Process & Upload to R2 through Next.js
    const targetFilename = customFilename || file.name;
    const mimeType = resolveMimeType(targetFilename, file.type);
    const rawExt = targetFilename.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "";
    const fileExt = rawExt || "bin";
    const uniqueFileName = `${user.id}/${Date.now()}-${Math.random().toString(36).substring(7)}.${fileExt}`;

    let r2Uploaded = false;
    try {
      const buffer = Buffer.from(await file.arrayBuffer());
      await uploadFileToR2(buffer, uniqueFileName, mimeType);
      r2Uploaded = true;

      // 3. Database Metadata Sync
      const { data: fileData, error: fileInsertError } = await admin
        .from("files")
        .insert({
          owner_id: user.id,
          r2_object_key: uniqueFileName,
          filename: targetFilename,
          mime_type: mimeType,
          size_bytes: file.size,
        })
        .select()
        .single();

      if (fileInsertError || !fileData) {
        throw new Error("Database metadata sync failed.");
      }

      const { data: vaultItem, error: vaultInsertError } = await admin
        .from("vault_items")
        .insert({
          file_id: fileData.id,
          owner_id: user.id,
          item_type: "file",
          is_private: true,
          ...(contentHash ? { content_hash: contentHash } : {}),
          ...(initialTags.length > 0 ? { tags: initialTags } : {}),
          ...(folderId ? { folder_id: folderId } : {}),
        })
        .select()
        .single();

      if (vaultInsertError || !vaultItem) {
        await admin.from("files").delete().eq("id", fileData.id);
        throw new Error("Vault linkage failed.");
      }

      return NextResponse.json({
        success: true,
        data: fileData,
        vaultItem,
      });
    } catch (uploadErr) {
      await admin.rpc("decrement_storage", { p_user_id: user.id, p_bytes: file.size });
      if (r2Uploaded) {
        await deleteFileFromR2(uniqueFileName).catch(() => {});
      }
      throw uploadErr;
    }
  } catch (error: unknown) {
    console.error("Upload route error:", error);
    return NextResponse.json(
      { error: "Internal server error." },
      { status: 500 }
    );
  }
}
