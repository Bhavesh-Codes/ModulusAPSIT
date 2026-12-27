import { type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

export async function proxy(request: NextRequest) {
  return await updateSession(request);
}

export default proxy;

export const config = {
  matcher: [
    /*
     * Match all request paths except for:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico / favicon.jpeg
     * - api/keepalive (Vercel cron endpoint, secured via CRON_SECRET)
     * - image / media assets
     */
    "/((?!_next/static|_next/image|favicon\\.ico|favicon\\.jpeg|api/keepalive(?:/|$)|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
