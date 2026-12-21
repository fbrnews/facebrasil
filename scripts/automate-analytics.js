
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const path = require('path');

/**
 * Script de Automação de Analytics - Facebrasil
 * Regras Atualizadas:
 * - Artigos: simulação automática de views removida (apenas views reais via leitor).
 * - Anúncios (Ativos):
 *    - +1 view a cada 120 min (horas pares)
 */

async function runAutomation() {
    console.log(`[${new Date().toISOString()}] Iniciando automação de analytics...`);

    const envPath = path.resolve(process.cwd(), '.env.local');
    if (!fs.existsSync(envPath)) {
        console.error('Arquivo .env.local não encontrado na raiz do projeto.');
        return;
    }

    const envFile = fs.readFileSync(envPath, 'utf-8');
    const env = {};
    envFile.split('\n').forEach(line => {
        const [key, ...valueParts] = line.split('=');
        if (key && valueParts.length > 0) {
            env[key.trim()] = valueParts.join('=').trim();
        }
    });

    const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    const supabase = createClient(supabaseUrl, supabaseKey);

    const now = new Date();
    const currentMinute = now.getMinutes();
    const currentHour = now.getHours();
    let updatedCount = 0;

    // Fases de decaimento
    const phase2Date = new Date('2026-07-05T00:00:00-03:00');
    const phase3Date = new Date('2026-07-12T00:00:00-03:00');
    const phase4Date = new Date('2026-07-19T00:00:00-03:00');

    let adsIntervalHours = 2;     // Atual: ~120 mins

    if (now >= phase4Date) {
      adsIntervalHours = 10;     // ~600 mins
    } else if (now >= phase3Date) {
      adsIntervalHours = 8;      // ~480 mins
    } else if (now >= phase2Date) {
      adsIntervalHours = 4;      // ~240 mins
    }

    // Processamento automático de views de artigos desativado permanentemente.

    // Processar Anúncios (frequência dinâmica)
    const { data: ads, error: adsError } = await supabase
        .from('ads')
        .select('id, views')
        .eq('is_active', true);

    if (adsError) {
        console.error('Erro ao buscar anúncios:', adsError);
    } else if (ads && currentHour % adsIntervalHours === 0 && currentMinute >= 0 && currentMinute <= 2) {
        console.log(`Incrementando views para ${ads.length} anúncios ativos...`);
        for (const ad of ads) {
            await supabase.from('ads').update({ views: (ad.views || 0) + 1 }).eq('id', ad.id);
            updatedCount++;
        }
    }

    console.log(`[${new Date().toISOString()}] Automação finalizada. Total de incrementos: ${updatedCount}`);
}

runAutomation();
