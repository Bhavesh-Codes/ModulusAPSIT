"use client"

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { createClient } from "@/lib/supabase/client"

export function QueryProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60 * 1000,
        refetchOnWindowFocus: false,
        // Only retry once — the default 3 retries generate a flood of "Failed to fetch"
        // errors in the console whenever a session expires or an API route returns non-OK.
        retry: 1,
        retryDelay: 500,
      },
    },
  }))

  const lastUserIdRef = useRef<string | null>(null)

  useEffect(() => {
    const supabase = createClient()
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      const nextUserId = session?.user?.id ?? null
      if (event === "SIGNED_OUT" || (lastUserIdRef.current && nextUserId !== lastUserIdRef.current)) {
        queryClient.clear()
      }
      lastUserIdRef.current = nextUserId
    })
    return () => {
      subscription.unsubscribe()
    }
  }, [queryClient])

  return (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  )
}
