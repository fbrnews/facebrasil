import { getSupabaseAdmin } from '@/lib/supabase-admin';
import { toPublicStorageUrl } from '@/lib/supabase/server-config';
import { NextResponse, NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
    console.log('[Upload API] Request received');
    try {
        const contentType = req.headers.get('content-type') || '';
        console.log('[Upload API] Content-Type:', contentType);

        const formData = await req.formData();
        const file = formData.get('image') as File;

        if (!file) {
            console.error('[Upload API] No image provided');
            return NextResponse.json({ error: 'No image provided' }, { status: 400 });
        }

        console.log(`[Upload API] Uploading file: ${file.name} (${file.size} bytes)`);

        const filename = `${Date.now()}-${file.name.replace(/[^a-zA-Z0-9.]/g, '_')}`;

        const supabase = getSupabaseAdmin();

        const { data, error } = await supabase.storage
            .from('blog-assets')
            .upload(filename, file, {
                cacheControl: '3600',
                upsert: false
            });

        if (error) {
            console.error('[Upload API] Supabase error:', error);
            throw error;
        }

        console.log('[Upload API] Upload successful, getting public URL...');

        const { data: { publicUrl: rawPublicUrl } } = supabase.storage
            .from('blog-assets')
            .getPublicUrl(filename);

        const publicUrl = toPublicStorageUrl(rawPublicUrl);

        console.log('[Upload API] Success:', publicUrl);
        return NextResponse.json({ url: publicUrl });
    } catch (error: any) {
        console.error('[Upload API] Catch Error:', error);
        return NextResponse.json({
            error: error.message || 'Erro interno no servidor de upload',
            details: error.toString()
        }, { status: 500 });
    }
}
