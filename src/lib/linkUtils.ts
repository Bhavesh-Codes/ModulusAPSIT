const VALID_ID_RE = /^[a-zA-Z0-9_-]+$/
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"])

export function getUrlDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "")
  } catch {
    return url
  }
}

export function getYouTubeVideoId(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.protocol !== "https:" && u.protocol !== "http:") return null
    const host = u.hostname.toLowerCase()
    if (!YOUTUBE_HOSTS.has(host)) return null
    const id = host === "youtu.be" ? u.pathname.slice(1).split("/")[0] : u.searchParams.get("v")
    return id && VALID_ID_RE.test(id) ? id : null
  } catch {
    /* ignore */
  }
  return null
}

export function getYouTubePlaylistId(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.protocol !== "https:" && u.protocol !== "http:") return null
    const host = u.hostname.toLowerCase()
    if (!YOUTUBE_HOSTS.has(host)) return null
    const id = u.searchParams.get("list")
    return id && VALID_ID_RE.test(id) ? id : null
  } catch {
    return null
  }
}

export function getGoogleDriveInfo(url: string): { type: "file" | "folder"; id: string } | null {
  try {
    const u = new URL(url)
    if (u.protocol !== "https:" && u.protocol !== "http:") return null
    if (u.hostname.toLowerCase() !== "drive.google.com") return null
    const fileMatch = u.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/)
    if (fileMatch) return { type: "file", id: fileMatch[1] }
    const folderMatch = u.pathname.match(/\/folders\/([a-zA-Z0-9_-]+)/)
    if (folderMatch) return { type: "folder", id: folderMatch[1] }
    const id = u.searchParams.get("id")
    if (id && VALID_ID_RE.test(id)) return { type: "file", id }
  } catch {
    /* ignore */
  }
  return null
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes) return "0 Bytes"
  const k = 1024
  const sizes = ["Bytes", "KB", "MB", "GB"]
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i]
}
