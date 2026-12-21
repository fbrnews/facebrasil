-- ============================================================================
-- Migration: Remove article view simulation artifacts
-- Purpose: Drop legacy increment_article_views RPC and disable_view_simulation
--          column so article views rely solely on real reader sessions
--          (upsert_article_read).
-- ============================================================================

DROP FUNCTION IF EXISTS custom_facebrasil.increment_article_views(uuid);
DROP FUNCTION IF EXISTS public.increment_article_views(uuid);

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'custom_facebrasil'
          AND table_name = 'articles'
          AND column_name = 'disable_view_simulation'
    ) THEN
        ALTER TABLE custom_facebrasil.articles
            DROP COLUMN disable_view_simulation;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'articles'
          AND column_name = 'disable_view_simulation'
    ) THEN
        ALTER TABLE public.articles
            DROP COLUMN disable_view_simulation;
    END IF;
END $$;
