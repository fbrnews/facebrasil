#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

const ROOT_DIR = process.cwd();

function printHelp() {
    console.log(`
Uso:
  node scripts/supabase-migrate-selfhosted.mjs [opções]

Opções:
  --only-backup          Apenas gera o backup completo local (SQL + Storage)
  --only-restore         Apenas restaura no destino (exige --from=<pasta>)
  --from=<caminho>       Pasta de um backup existente para usar no --only-restore
  --skip-db              Pula backup/restauração do banco de dados
  --skip-storage         Pula backup/restauração dos arquivos do Storage
  --dry-run              Valida conexões, lista tabelas/buckets/arquivos sem alterar nada
  --env=<arquivo>        Arquivo de variáveis alternativo (padrão: env.backup ou .env.backup)
  --help                 Mostra esta ajuda
`);
}

function parseArgs(argv) {
    const args = {
        onlyBackup: false,
        onlyRestore: false,
        from: null,
        skipDb: false,
        skipStorage: false,
        dryRun: false,
        envFile: null,
        help: false,
    };

    for (const raw of argv) {
        if (raw === '--only-backup') args.onlyBackup = true;
        else if (raw === '--only-restore') args.onlyRestore = true;
        else if (raw === '--skip-db') args.skipDb = true;
        else if (raw === '--skip-storage') args.skipStorage = true;
        else if (raw === '--dry-run') args.dryRun = true;
        else if (raw === '--help' || raw === '-h') args.help = true;
        else if (raw.startsWith('--from=')) args.from = raw.slice('--from='.length);
        else if (raw.startsWith('--env=')) args.envFile = raw.slice('--env='.length);
        else {
            throw new Error(`Argumento desconhecido: ${raw}`);
        }
    }

    if (args.onlyBackup && args.onlyRestore) {
        throw new Error('Use apenas --only-backup ou --only-restore, não ambos.');
    }
    if (args.onlyRestore && !args.from) {
        throw new Error('Ao usar --only-restore, informe --from=<pasta-do-backup>.');
    }

    return args;
}

function loadEnvFile(explicitPath) {
    const candidates = explicitPath
        ? [path.resolve(ROOT_DIR, explicitPath)]
        : [
              path.resolve(ROOT_DIR, 'env.backup'),
              path.resolve(ROOT_DIR, '.env.backup'),
          ];

    const found = candidates.find((p) => fs.existsSync(p));
    if (!found) {
        throw new Error(
            `Arquivo de configuração não encontrado. Crie "env.backup" na raiz (use "env.backup.example" como modelo).`
        );
    }

    const content = fs.readFileSync(found, 'utf-8');
    const env = {};

    for (const rawLine of content.split(/\r?\n/)) {
        let line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        if (line.startsWith('export ')) line = line.slice(7).trim();
        const eqIdx = line.indexOf('=');
        if (eqIdx === -1) continue;

        const key = line.slice(0, eqIdx).trim();
        let value = line.slice(eqIdx + 1).trim();

        if (
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))
        ) {
            value = value.slice(1, -1).trim();
        } else {
            // Remove inline comment outside quotes (e.g., VALUE=https://... # comment)
            value = value.replace(/\s+#.*$/, '').trim();
        }

        env[key] = value;
    }

    console.log(`[ENV] Variáveis carregadas de: ${path.relative(ROOT_DIR, found)}`);
    return env;
}

function requireVars(env, keys) {
    const missing = keys.filter((k) => !env[k] || !String(env[k]).trim());
    if (missing.length > 0) {
        throw new Error(`Variáveis obrigatórias ausentes no env.backup: ${missing.join(', ')}`);
    }
}

function validateHttpUrl(varName, value) {
    let parsed;
    try {
        parsed = new URL(value);
    } catch {
        throw new Error(
            `${varName} inválida ("${value}"). Informe uma URL HTTP/HTTPS completa (ex.: https://xxxx.supabase.co)`
        );
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(
            `${varName} deve usar protocolo http:// ou https:// (recebido: "${parsed.protocol}"). Strings postgresql:// devem ir em SOURCE_DB_URL / DEST_DB_URL.`
        );
    }
}

function validatePostgresUrl(varName, value) {
    let parsed;
    try {
        parsed = new URL(value);
    } catch {
        throw new Error(
            `${varName} inválida. Informe a Connection String do Postgres (ex.: postgresql://postgres:SENHA@HOST:5432/postgres)`
        );
    }
    if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
        throw new Error(
            `${varName} deve usar protocolo postgresql:// ou postgres:// (recebido: "${parsed.protocol}"). URLs https:// devem ir em SOURCE_SUPABASE_URL / DEST_SUPABASE_URL.`
        );
    }
    if (parsed.hostname === 'http' || parsed.hostname === 'https' || parsed.pathname.startsWith('//')) {
        throw new Error(
            `${varName} contém "http://" ou "https://" após o "@". Remova o protocolo antes do IP/host (ex.: ...@SEU_HOST_OU_IP:5432/postgres).`
        );
    }
}

function commandExists(cmd) {
    const checkCmd = process.platform === 'win32' ? 'where' : 'which';
    const res = spawnSync(checkCmd, [cmd], { stdio: 'ignore' });
    return res.status === 0;
}

function rewriteLocalhostForDocker(dbUrl) {
    try {
        const parsed = new URL(dbUrl);
        if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1') {
            parsed.hostname = 'host.docker.internal';
            return parsed.toString();
        }
    } catch {
        // Retorna original caso não seja URI padrão
    }
    return dbUrl;
}

function detectPgRunner(dockerImage) {
    const hasNativeDump = commandExists('pg_dump');
    const hasNativePsql = commandExists('psql');
    if (hasNativeDump && hasNativePsql) {
        return { mode: 'native' };
    }

    if (!commandExists('docker')) {
        throw new Error(
            'Nem pg_dump/psql nem Docker foram encontrados no PATH. Instale o Docker Desktop ou PostgreSQL client tools.'
        );
    }

    const dockerCheck = spawnSync('docker', ['info'], { stdio: 'ignore' });
    if (dockerCheck.status !== 0) {
        throw new Error('Docker encontrado, mas o daemon não está rodando. Inicie o Docker Desktop e tente novamente.');
    }

    return { mode: 'docker', image: dockerImage };
}

function runPgTool(runner, backupDir, tool, args, { captureStdout = false } = {}) {
    if (runner.mode === 'native') {
        const res = spawnSync(tool, args, {
            encoding: 'utf-8',
            maxBuffer: 1024 * 1024 * 256,
            stdio: captureStdout ? ['ignore', 'pipe', 'pipe'] : 'inherit',
        });
        if (res.status !== 0) {
            throw new Error(`Falha ao executar ${tool}: ${res.stderr || `código ${res.status}`}`);
        }
        return res;
    }

    const dockerArgs = [
        'run',
        '--rm',
        '-v',
        `${backupDir}:/backup`,
        runner.image,
        tool,
        ...args,
    ];

    const res = spawnSync('docker', dockerArgs, {
        encoding: 'utf-8',
        maxBuffer: 1024 * 1024 * 256,
        stdio: captureStdout ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });

    if (res.status !== 0) {
        throw new Error(
            `Falha ao executar ${tool} via Docker (${runner.image}):\n${res.stderr || res.stdout || `código ${res.status}`}`
        );
    }
    return res;
}

function formatTimestamp() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function sanitizeSqlForCrossVersion(sqlPath) {
    let sql = fs.readFileSync(sqlPath, 'utf-8');
    sql = sql.replace(/^CREATE SCHEMA public;\r?$/gm, 'CREATE SCHEMA IF NOT EXISTS public;');
    // Remove parâmetro exclusivo do Postgres 17 caso o destino Self-Hosted seja Postgres 15/16
    sql = sql.replace(/^SET transaction_timeout = .*;\r?$/gm, '-- $&');
    fs.writeFileSync(sqlPath, sql, 'utf-8');
}

function backupDatabase(runner, backupDir, sourceDbUrl, schema) {
    console.log('\n[1/4] Gerando dump SQL do banco de dados de origem...');
    const dbUrl = runner.mode === 'docker' ? rewriteLocalhostForDocker(sourceDbUrl) : sourceDbUrl;
    const outPath = (filename) =>
        runner.mode === 'docker' ? `/backup/${filename}` : path.join(backupDir, filename);

    console.log('  -> Exportando auth.users e auth.identities...');
    runPgTool(runner, backupDir, 'pg_dump', [
        dbUrl,
        '--data-only',
        '--inserts',
        '--column-inserts',
        '--on-conflict-do-nothing',
        '-t',
        'auth.users',
        '-t',
        'auth.identities',
        '-f',
        outPath('01_auth.sql'),
    ]);
    sanitizeSqlForCrossVersion(path.join(backupDir, '01_auth.sql'));

    console.log(`  -> Exportando schema "${schema}" completo (estrutura + dados + funções + RLS)...`);
    runPgTool(runner, backupDir, 'pg_dump', [
        dbUrl,
        `--schema=${schema}`,
        '--no-owner',
        '--no-privileges',
        '-f',
        outPath('02_public.sql'),
    ]);
    sanitizeSqlForCrossVersion(path.join(backupDir, '02_public.sql'));

    console.log('  -> Exportando metadados de storage.buckets e storage.objects...');
    runPgTool(runner, backupDir, 'pg_dump', [
        dbUrl,
        '--data-only',
        '--inserts',
        '--column-inserts',
        '--on-conflict-do-nothing',
        '-t',
        'storage.buckets',
        '-t',
        'storage.objects',
        '-f',
        outPath('03_storage_meta.sql'),
    ]);

    console.log('[OK] Dumps SQL gerados com sucesso.');
}

function restoreDatabase(runner, backupDir, destDbUrl, schema, sourceUrl, destUrl, replaceUrls) {
    console.log('\n[3/4] Restaurando banco de dados no Supabase Self-Hosted...');
    const dbUrl = runner.mode === 'docker' ? rewriteLocalhostForDocker(destDbUrl) : destDbUrl;
    const inPath = (filename) =>
        runner.mode === 'docker' ? `/backup/${filename}` : path.join(backupDir, filename);

    const authSql = path.join(backupDir, '01_auth.sql');
    const publicSql = path.join(backupDir, '02_public.sql');

    if (!fs.existsSync(authSql) || !fs.existsSync(publicSql)) {
        throw new Error(`Arquivos SQL não encontrados em ${backupDir}`);
    }

    // Remove temporariamente o trigger on_auth_user_created caso já exista no destino
    // para evitar conflito com profiles já exportados no backup_public.sql.
    const preAuthSql = `
DO $$
BEGIN
    DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
EXCEPTION WHEN OTHERS THEN
    NULL;
END $$;
`;
    fs.writeFileSync(path.join(backupDir, '00_pre_auth.sql'), preAuthSql, 'utf-8');
    runPgTool(runner, backupDir, 'psql', [dbUrl, '-f', inPath('00_pre_auth.sql')]);

    console.log('  -> Restaurando auth.users e auth.identities...');
    runPgTool(runner, backupDir, 'psql', [dbUrl, '-v', 'ON_ERROR_STOP=1', '-f', inPath('01_auth.sql')]);

    console.log(`  -> Restaurando schema "${schema}"...`);
    const publicRes = runPgTool(runner, backupDir, 'psql', [dbUrl, '-f', inPath('02_public.sql')], {
        captureStdout: true,
    });
    if (publicRes.stderr && publicRes.stderr.trim()) {
        fs.writeFileSync(path.join(backupDir, 'restore_public.log'), publicRes.stderr, 'utf-8');
        console.log('  [INFO] Avisos/logs de restauração salvos em restore_public.log');
    }

    console.log(`  -> Garantindo permissões no schema "${schema}" para anon, authenticated e service_role...`);
    const grantsSql = `
GRANT USAGE ON SCHEMA ${schema} TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA ${schema} TO anon, authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA ${schema} TO anon, authenticated, service_role;
GRANT ALL ON ALL ROUTINES IN SCHEMA ${schema} TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT ALL ON ROUTINES TO anon, authenticated, service_role;
`;
    fs.writeFileSync(path.join(backupDir, '04_grants.sql'), grantsSql, 'utf-8');
    runPgTool(runner, backupDir, 'psql', [dbUrl, '-v', 'ON_ERROR_STOP=1', '-f', inPath('04_grants.sql')]);

    if (replaceUrls && sourceUrl && destUrl && sourceUrl !== destUrl) {
        const cleanSource = sourceUrl.replace(/\/$/, '').replace(/'/g, "''");
        const cleanDest = destUrl.replace(/\/$/, '').replace(/'/g, "''");
        console.log(`  -> Atualizando URLs de mídia (${cleanSource} -> ${cleanDest})...`);

        const replaceSql = `
DO $$
BEGIN
    IF to_regclass('${schema}.articles') IS NOT NULL THEN
        UPDATE ${schema}.articles
        SET
            content = REPLACE(content, '${cleanSource}', '${cleanDest}'),
            featured_image = REPLACE(featured_image::text, '${cleanSource}', '${cleanDest}')::jsonb
        WHERE content LIKE '%${cleanSource}%'
           OR featured_image::text LIKE '%${cleanSource}%';
    END IF;

    IF to_regclass('${schema}.ads') IS NOT NULL THEN
        UPDATE ${schema}.ads
        SET
            image_url = REPLACE(image_url, '${cleanSource}', '${cleanDest}'),
            mobile_image_url = REPLACE(mobile_image_url, '${cleanSource}', '${cleanDest}')
        WHERE image_url LIKE '%${cleanSource}%'
           OR mobile_image_url LIKE '%${cleanSource}%';
    END IF;

    IF to_regclass('${schema}.profiles') IS NOT NULL THEN
        UPDATE ${schema}.profiles
        SET avatar_url = REPLACE(avatar_url, '${cleanSource}', '${cleanDest}')
        WHERE avatar_url LIKE '%${cleanSource}%';
    END IF;

    IF to_regclass('${schema}.static_pages') IS NOT NULL THEN
        UPDATE ${schema}.static_pages
        SET
            content = REPLACE(content, '${cleanSource}', '${cleanDest}'),
            featured_image = REPLACE(featured_image, '${cleanSource}', '${cleanDest}')
        WHERE content LIKE '%${cleanSource}%'
           OR featured_image LIKE '%${cleanSource}%';
    END IF;
END $$;
`;
        fs.writeFileSync(path.join(backupDir, '05_replace_urls.sql'), replaceSql, 'utf-8');
        runPgTool(runner, backupDir, 'psql', [dbUrl, '-v', 'ON_ERROR_STOP=1', '-f', inPath('05_replace_urls.sql')]);
    }

    console.log('[OK] Banco de dados restaurado no Self-Hosted.');
}

async function listBucketFilesRecursive(client, bucketName, prefix = '') {
    const files = [];
    let offset = 0;
    const limit = 1000;

    while (true) {
        const { data, error } = await client.storage.from(bucketName).list(prefix, {
            limit,
            offset,
            sortBy: { column: 'name', order: 'asc' },
        });

        if (error) {
            throw new Error(`Erro ao listar bucket "${bucketName}" em "${prefix}": ${error.message}`);
        }

        if (!data || data.length === 0) break;

        for (const item of data) {
            if (!item.name || item.name === '.emptyFolderPlaceholder') continue;
            const fullPath = prefix ? `${prefix}/${item.name}` : item.name;
            if (item.id) {
                files.push({
                    path: fullPath,
                    mimetype: item.metadata?.mimetype || undefined,
                    size: item.metadata?.size || 0,
                });
            } else {
                const subFiles = await listBucketFilesRecursive(client, bucketName, fullPath);
                files.push(...subFiles);
            }
        }

        if (data.length < limit) break;
        offset += limit;
    }

    return files;
}

async function runWithConcurrency(items, concurrency, worker) {
    let index = 0;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (index < items.length) {
            const current = items[index++];
            await worker(current);
        }
    });
    await Promise.all(workers);
}

async function withRetry(fn, retries = 3) {
    let lastErr;
    for (let attempt = 1; attempt <= retries; attempt++) {
        try {
            return await fn();
        } catch (err) {
            lastErr = err;
            if (attempt < retries) {
                await new Promise((r) => setTimeout(r, 800 * attempt));
            }
        }
    }
    throw lastErr;
}

async function backupStorage(sourceClient, backupDir, concurrency, dryRun) {
    console.log('\n[2/4] Listando e baixando arquivos do Storage de origem...');
    const { data: buckets, error: bucketsErr } = await sourceClient.storage.listBuckets();
    if (bucketsErr) {
        throw new Error(`Erro ao listar buckets na origem: ${bucketsErr.message}`);
    }

    const manifest = {
        exportedAt: new Date().toISOString(),
        buckets: [],
    };

    const storageDir = path.join(backupDir, 'storage');
    if (!dryRun) {
        fs.mkdirSync(storageDir, { recursive: true });
    }

    for (const bucket of buckets || []) {
        const files = await listBucketFilesRecursive(sourceClient, bucket.name);
        console.log(`  -> Bucket "${bucket.name}" (public=${bucket.public}): ${files.length} arquivos encontrados.`);

        manifest.buckets.push({
            id: bucket.id,
            name: bucket.name,
            public: bucket.public,
            file_size_limit: bucket.file_size_limit ?? null,
            allowed_mime_types: bucket.allowed_mime_types ?? null,
            files,
        });

        if (dryRun || files.length === 0) continue;

        let done = 0;
        await runWithConcurrency(files, concurrency, async (fileInfo) => {
            const localFilePath = path.join(storageDir, bucket.name, ...fileInfo.path.split('/'));
            fs.mkdirSync(path.dirname(localFilePath), { recursive: true });

            await withRetry(async () => {
                const { data: blob, error: dlErr } = await sourceClient.storage
                    .from(bucket.name)
                    .download(fileInfo.path);
                if (dlErr || !blob) {
                    throw new Error(`Download falhou (${bucket.name}/${fileInfo.path}): ${dlErr?.message}`);
                }
                const buffer = Buffer.from(await blob.arrayBuffer());
                fs.writeFileSync(localFilePath, buffer);
            });

            done += 1;
            if (done % 50 === 0 || done === files.length) {
                console.log(`     [${bucket.name}] Download: ${done}/${files.length}`);
            }
        });
    }

    if (!dryRun) {
        fs.writeFileSync(path.join(backupDir, 'storage-manifest.json'), JSON.stringify(manifest, null, 2), 'utf-8');
    }
    console.log('[OK] Backup do Storage concluído.');
    return manifest;
}

async function restoreStorage(destClient, backupDir, concurrency) {
    console.log('\n[4/4] Restaurando buckets e arquivos do Storage no Self-Hosted...');
    const manifestPath = path.join(backupDir, 'storage-manifest.json');
    if (!fs.existsSync(manifestPath)) {
        throw new Error(`Manifesto do Storage não encontrado em ${manifestPath}`);
    }

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    const { data: existingBuckets, error: listErr } = await destClient.storage.listBuckets();
    if (listErr) {
        throw new Error(`Erro ao listar buckets no destino: ${listErr.message}`);
    }
    const existingSet = new Set((existingBuckets || []).map((b) => b.name));

    for (const bucket of manifest.buckets) {
        if (!existingSet.has(bucket.name)) {
            const options = { public: Boolean(bucket.public) };
            if (bucket.file_size_limit) options.fileSizeLimit = bucket.file_size_limit;
            if (bucket.allowed_mime_types) options.allowedMimeTypes = bucket.allowed_mime_types;

            const { error: createErr } = await destClient.storage.createBucket(bucket.name, options);
            if (createErr) {
                throw new Error(`Erro ao criar bucket "${bucket.name}" no destino: ${createErr.message}`);
            }
            console.log(`  -> Bucket "${bucket.name}" criado no destino.`);
        } else {
            console.log(`  -> Bucket "${bucket.name}" já existe no destino.`);
        }

        if (!bucket.files || bucket.files.length === 0) continue;

        let done = 0;
        const errors = [];
        await runWithConcurrency(bucket.files, concurrency, async (fileInfo) => {
            const localFilePath = path.join(backupDir, 'storage', bucket.name, ...fileInfo.path.split('/'));
            if (!fs.existsSync(localFilePath)) {
                errors.push(`Arquivo local ausente: ${localFilePath}`);
                return;
            }

            const buffer = fs.readFileSync(localFilePath);
            try {
                await withRetry(async () => {
                    const { error: upErr } = await destClient.storage
                        .from(bucket.name)
                        .upload(fileInfo.path, buffer, {
                            upsert: true,
                            contentType: fileInfo.mimetype || 'application/octet-stream',
                        });
                    if (upErr) {
                        throw new Error(upErr.message);
                    }
                });
            } catch (err) {
                errors.push(`${bucket.name}/${fileInfo.path}: ${err.message}`);
            }

            done += 1;
            if (done % 50 === 0 || done === bucket.files.length) {
                console.log(`     [${bucket.name}] Upload: ${done}/${bucket.files.length}`);
            }
        });

        if (errors.length > 0) {
            const errLogPath = path.join(backupDir, `storage-errors-${bucket.name}.log`);
            fs.writeFileSync(errLogPath, errors.join('\n'), 'utf-8');
            console.warn(`  [AVISO] ${errors.length} falha(s) no bucket "${bucket.name}". Veja: ${errLogPath}`);
        }
    }

    console.log('[OK] Storage restaurado no Self-Hosted.');
}

async function verifyMigration(sourceClient, destClient) {
    console.log('\n[VERIFICAÇÃO] Comparando contagens principais entre Origem e Destino...');
    const tables = ['articles', 'profiles', 'categories', 'ads', 'article_reads'];

    for (const table of tables) {
        const [srcRes, dstRes] = await Promise.all([
            sourceClient.from(table).select('*', { count: 'exact', head: true }),
            destClient.from(table).select('*', { count: 'exact', head: true }),
        ]);

        const srcCount = srcRes.error ? `erro(${srcRes.error.message})` : srcRes.count;
        const dstCount = dstRes.error ? `erro(${dstRes.error.message})` : dstRes.count;
        console.log(`  - ${table.padEnd(15)} | Origem: ${String(srcCount).padEnd(8)} | Destino: ${dstCount}`);
    }
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        printHelp();
        return;
    }

    const env = loadEnvFile(args.envFile);
    const schema = env.DB_SCHEMA || 'public';
    const dockerImage = env.PG_DOCKER_IMAGE || 'postgres:15';
    const concurrency = Math.max(1, Number(env.STORAGE_CONCURRENCY || 5));
    const replaceUrls = String(env.REPLACE_STORAGE_URLS ?? 'true').toLowerCase() === 'true';

    if (!args.onlyRestore) {
        if (!args.skipDb) requireVars(env, ['SOURCE_DB_URL']);
        if (!args.skipStorage) requireVars(env, ['SOURCE_SUPABASE_URL', 'SOURCE_SERVICE_ROLE_KEY']);
    }

    if (!args.onlyBackup && !args.dryRun) {
        if (!args.skipDb) requireVars(env, ['DEST_DB_URL']);
        if (!args.skipStorage) requireVars(env, ['DEST_SUPABASE_URL', 'DEST_SERVICE_ROLE_KEY']);
    }

    const baseDir = path.resolve(ROOT_DIR, env.BACKUP_BASE_DIR || './backups');
    const backupDir = args.onlyRestore
        ? path.resolve(ROOT_DIR, args.from)
        : path.join(baseDir, `supabase-${formatTimestamp()}`);

    if (!args.dryRun) {
        fs.mkdirSync(backupDir, { recursive: true });
        console.log(`[DIR] Pasta de trabalho: ${backupDir}`);
    }

    const runner = args.skipDb ? null : detectPgRunner(dockerImage);
    if (runner) {
        console.log(
            runner.mode === 'native'
                ? '[PG] Usando pg_dump/psql nativos do sistema.'
                : `[PG] Usando pg_dump/psql via Docker (${runner.image}).`
        );
    }

    if (env.SOURCE_DB_URL) validatePostgresUrl('SOURCE_DB_URL', env.SOURCE_DB_URL);
    if (env.DEST_DB_URL) validatePostgresUrl('DEST_DB_URL', env.DEST_DB_URL);
    if (env.SOURCE_SUPABASE_URL) validateHttpUrl('SOURCE_SUPABASE_URL', env.SOURCE_SUPABASE_URL);
    if (env.DEST_SUPABASE_URL) validateHttpUrl('DEST_SUPABASE_URL', env.DEST_SUPABASE_URL);

    const sourceClient =
        !args.onlyRestore && env.SOURCE_SUPABASE_URL && env.SOURCE_SERVICE_ROLE_KEY
            ? createClient(env.SOURCE_SUPABASE_URL, env.SOURCE_SERVICE_ROLE_KEY, {
                  db: { schema },
                  auth: { persistSession: false, autoRefreshToken: false },
              })
            : null;

    const destClient =
        !args.onlyBackup && env.DEST_SUPABASE_URL && env.DEST_SERVICE_ROLE_KEY
            ? createClient(env.DEST_SUPABASE_URL, env.DEST_SERVICE_ROLE_KEY, {
                  db: { schema },
                  auth: { persistSession: false, autoRefreshToken: false },
              })
            : null;

    if (args.dryRun) {
        console.log('\n[DRY-RUN] Validando conexões sem gravar dados...');
        let hasFailure = false;

        if (!args.skipDb && runner) {
            for (const [label, url] of [
                ['Origem Postgres', env.SOURCE_DB_URL],
                ['Destino Postgres', env.DEST_DB_URL],
            ]) {
                if (!url) continue;
                try {
                    const pgUrl = runner.mode === 'docker' ? rewriteLocalhostForDocker(url) : url;
                    runPgTool(runner, ROOT_DIR, 'psql', [pgUrl, '-c', 'SELECT 1;'], { captureStdout: true });
                    console.log(`  -> ${label}: OK`);
                } catch (err) {
                    hasFailure = true;
                    console.error(`  -> ${label}: FALHOU (${err.message})`);
                }
            }
        }

        if (sourceClient && !args.skipStorage) {
            try {
                await backupStorage(sourceClient, backupDir, concurrency, true);
            } catch (err) {
                hasFailure = true;
                console.error(`  -> Origem Storage API: FALHOU (${err.message})`);
            }
        }

        if (sourceClient) {
            const { count, error } = await sourceClient.from('articles').select('*', { count: 'exact', head: true });
            if (error) {
                hasFailure = true;
                console.error(`  -> Origem (${schema}.articles): FALHOU (${error.message})`);
            } else {
                console.log(`  -> Origem (${schema}.articles): ${count} registros`);
            }
        }

        if (destClient) {
            const destHost = new URL(env.DEST_SUPABASE_URL).host;
            const { error } = await destClient.storage.listBuckets();
            if (error) {
                hasFailure = true;
                console.error(`  -> Destino Storage API (${destHost}): FALHOU (${error.message})`);
            } else {
                console.log(`  -> Destino Storage API (${destHost}): OK`);
            }
        }

        if (hasFailure) {
            throw new Error('Uma ou mais conexões falharam no dry-run. Verifique as URLs e o DNS/acesso de rede.');
        }

        console.log('\n[DRY-RUN] Todas as conexões validadas com sucesso.');
        return;
    }

    if (!args.onlyRestore) {
        if (!args.skipDb) {
            backupDatabase(runner, backupDir, env.SOURCE_DB_URL, schema);
        }
        if (!args.skipStorage && sourceClient) {
            await backupStorage(sourceClient, backupDir, concurrency, false);
        }
    }

    if (!args.onlyBackup) {
        if (!args.skipDb) {
            restoreDatabase(
                runner,
                backupDir,
                env.DEST_DB_URL,
                schema,
                env.SOURCE_SUPABASE_URL,
                env.DEST_SUPABASE_URL,
                replaceUrls
            );
        }
        if (!args.skipStorage && destClient) {
            await restoreStorage(destClient, backupDir, concurrency);
        }
        if (sourceClient && destClient) {
            await verifyMigration(sourceClient, destClient);
        }
    }

    console.log(`\nConcluído! Backup preservado em: ${backupDir}`);
}

main().catch((err) => {
    console.error('\n[ERRO FATAL]', err.message || err);
    process.exit(1);
});
