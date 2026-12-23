import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { getServerSupabaseConfig } from './server-config'

export async function createClient() {
    const cookieStore = await cookies()
    const { url, anonKey, schema, cookieName } = getServerSupabaseConfig()

    return createServerClient(
        url,
        anonKey,
        {
            db: {
                schema: schema,
            },
            ...(cookieName ? { cookieOptions: { name: cookieName } } : {}),
            cookies: {
                get(name: string) {
                    return cookieStore.get(name)?.value
                },
                set(name: string, value: string, options: CookieOptions) {
                    try {
                        cookieStore.set({ name, value, ...options })
                    } catch (error) {
                        // The `set` method was called from a Server Component.
                        // This can be ignored if you have middleware refreshing
                        // user sessions.
                    }
                },
                remove(name: string, options: CookieOptions) {
                    try {
                        cookieStore.set({ name, value: '', ...options })
                    } catch (error) {
                        // The `delete` method was called from a Server Component.
                        // This can be ignored if you have middleware refreshing
                        // user sessions.
                    }
                },
            },
        }
    )
}
