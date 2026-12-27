import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

const ALLOWED_AVATAR_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

function detectImageMime(buf: Buffer): string | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (buf.length >= 6 && (buf.subarray(0, 6).toString("ascii") === "GIF87a" || buf.subarray(0, 6).toString("ascii") === "GIF89a")) {
    return "image/gif";
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  return null;
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const formData = await request.formData();
    const file = formData.get("file") as File | null;

    if (!file) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }

    const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB for avatars
    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json({ error: "Avatar exceeds 5MB limit." }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const detectedMime = detectImageMime(buffer);
    if (!detectedMime || !ALLOWED_AVATAR_TYPES[detectedMime] || (file.type && file.type !== detectedMime)) {
      return NextResponse.json(
        { error: "Only PNG, JPEG, WebP, and GIF images are allowed." },
        { status: 400 }
      );
    }

    const fileExt = ALLOWED_AVATAR_TYPES[detectedMime];
    const filePath = `${user.id}-${Date.now()}.${fileExt}`;

    const supabaseAdmin = createAdminClient();

    // Upload to Supabase 'avatars' bucket with validated MIME type
    const { error: uploadError } = await supabaseAdmin.storage
      .from('avatars')
      .upload(filePath, buffer, { upsert: true, contentType: detectedMime });

    if (uploadError) {
      console.error("Avatar upload error:", uploadError);
      return NextResponse.json({ error: "Failed to upload avatar to storage." }, { status: 500 });
    }

    // Get the public URL for the newly uploaded avatar
    const { data: publicUrlData } = supabase.storage
      .from('avatars')
      .getPublicUrl(filePath);

    const publicUrl = publicUrlData.publicUrl;

    // Update the profile_pic column in users table via admin client
    const { error: dbError } = await supabaseAdmin
      .from('users')
      .update({ profile_pic: publicUrl })
      .eq('id', user.id);

    if (dbError) {
      console.error("User DB update error:", dbError);
      return NextResponse.json({ error: "Failed to update profile pic in DB." }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      profile_pic: publicUrl
    });
  } catch (error: unknown) {
    console.error("Avatar route error:", error);
    return NextResponse.json(
      { error: "Internal server error." },
      { status: 500 }
    );
  }
}
