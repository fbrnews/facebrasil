export interface ServerSupabaseConfig {
    url: string;
    publicUrl: string;
    anonKey: string;
    serviceRoleKey: string;
    schema: string;
    cookieName?: string;
}

/**
 * Resolves Supabase configuration for server-side contexts (SSR, API routes, middleware).
 * When SUPABASE_INTERNAL_URL is set (e.g., Docker internal Kong URL on the same VPS),
 * server requests bypass external hairpin NAT while preserving the browser's cookie name.
 */
export function getServerSupabaseConfig(): ServerSupabaseConfig {
    const publicUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://dummy.supabase.co').replace(/\/$/, '');
    const internalUrl = process.env.SUPABASE_INTERNAL_URL?.trim().replace(/\/$/, '');
    const url = internalUrl || publicUrl;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || 'dummy_key';
    const schema = process.env.NEXT_PUBLIC_SUPABASE_SCHEMA || 'public';

    let cookieName: string | undefined;
    if (internalUrl && publicUrl) {
        try {
            cookieName = `sb-${new URL(publicUrl).hostname.split('.')[0]}-auth-token`;
        } catch {
            // Keep default cookie name if publicUrl is not a valid URL
        }
    }

    return { url, publicUrl, anonKey, serviceRoleKey, schema, cookieName };
}

/**
 * Rewrites a Supabase Storage URL generated with the internal server URL
 * back to the browser-accessible public Supabase URL.
 */
export function toPublicStorageUrl(rawUrl: string): string {
    const { url: serverUrl, publicUrl } = getServerSupabaseConfig();
    if (!rawUrl || !serverUrl || !publicUrl || serverUrl === publicUrl) {
        return rawUrl;
    }
    return rawUrl.startsWith(serverUrl)
        ? `${publicUrl}${rawUrl.slice(serverUrl.length)}`
        : rawUrl.replace(serverUrl, publicUrl);
}
