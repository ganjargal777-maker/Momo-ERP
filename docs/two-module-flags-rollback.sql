-- Manual, reviewed rollback only. Not a migration; never applied by the build.
-- Verify project lxjkkqypiwnnrjmnpick and the retained frontend deployment first.
-- Abort instead of overwriting a later operator's flag update.
DO $rollback$
BEGIN
  PERFORM 1 FROM public.feature_flags
    WHERE organization_id='6c8017d2-664b-4290-b8e5-c08067e23714' FOR UPDATE;
  IF (SELECT count(*) FROM public.feature_flags
      WHERE organization_id='6c8017d2-664b-4290-b8e5-c08067e23714'
        AND key IN ('momo_ai_ui','momo_ai_grounded_search','social_inbox_ui','social_inbox_read','social_inbox_ai_draft')
        AND enabled AND updated_at='2026-12-01T08:59:53.964049+00:00'::timestamptz
        AND updated_by IS NULL) <> 5 THEN
    RAISE EXCEPTION 'Release flags changed; do not overwrite a newer configuration';
  END IF;
  UPDATE public.feature_flags SET enabled=false,updated_at=statement_timestamp()
    WHERE organization_id='6c8017d2-664b-4290-b8e5-c08067e23714'
      AND key IN ('momo_ai_ui','momo_ai_grounded_search','social_inbox_ui','social_inbox_read','social_inbox_ai_draft');
END $rollback$;
