import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { getServerSupabaseConfig } from './supabase/server-config';

let client: SupabaseClient<any, any, any> | undefined;

export function getSupabaseAdmin(): SupabaseClient<any, any, any> {
    if (client) return client;

    const { url: supabaseUrl, serviceRoleKey: supabaseServiceKey, schema } = getServerSupabaseConfig();

    if ((!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) && process.env.NODE_ENV !== 'production') {
        console.warn('Supabase URL or Service Role Key is missing. Falling back to dummy values for build.');
    }

    client = createClient<any, any>(supabaseUrl, supabaseServiceKey, {
        db: {
            schema: schema as any,
        },
        auth: {
            autoRefreshToken: false,
            persistSession: false,
        },
    });

    return client;
}

// Legacy compatibility - exporting an object with getters
export const supabaseAdmin = {
    get auth() { return getSupabaseAdmin().auth; },
    get from() { return (table: string) => getSupabaseAdmin().from(table); },
    get storage() { return getSupabaseAdmin().storage; },
    get rpc() { return (...args: any[]) => (getSupabaseAdmin().rpc as any)(...args); },
} as any;

