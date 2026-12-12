-- ============================================================================
-- Trigger-function hardening for the features enabled on 2026-12-12 (database security advisor, same pattern as
-- 20261112110000_settings_enablement_hardening). Idempotent; no data, table, policy or behaviour change.
--   * programs_drop_contact() and programs_move_contact() are SECURITY DEFINER trigger functions. A trigger needs no EXECUTE
--     for the roles that fire it, so they are not callable over /rest/v1/rpc by anon or signed-in users.
--   * The five trigger functions the advisor reports with a mutable search_path get a fixed one.
-- ============================================================================
begin;

do $$
declare f text;
begin
  foreach f in array array['public.programs_drop_contact()', 'public.programs_move_contact()'] loop
    if to_regprocedure(f) is not null then
      execute format('revoke all on function %s from public, anon, authenticated', f);
    end if;
  end loop;
  foreach f in array array['public.plan_issues_reject_update()', 'public.programs_cancel_consistency()', 'public.run_events_append_only()',
                           'public.object_history_append_only()', 'public.plan_templates_append_only()'] loop
    if to_regprocedure(f) is not null then
      execute format('alter function %s set search_path = public', f);
    end if;
  end loop;
end $$;

commit;
