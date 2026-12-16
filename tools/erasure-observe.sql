-- Disposable erasure lab only. Run with the existing DB owner, not the Data API.
-- Replace the two NULL inputs only after independently matching the isolated DB,
-- the stopped worker and the authenticated ledger. Do not use for hosted staging.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog,pg_temp;
SET LOCAL row_security=off;
SET LOCAL statement_timeout='5s';
WITH input AS (
  SELECT NULL::text AS project_ref, NULL::uuid AS request_id
), candidate AS MATERIALIZED (
  SELECT j.player
  FROM input i
  JOIN cv_ops.erasure_gate g ON g.project_ref=i.project_ref AND g.singleton
  JOIN cv_ops.erasure_jobs j ON j.id=i.request_id
  WHERE i.project_ref ~ '^[a-z]{20}$'
    AND i.project_ref NOT IN ('rpcktfgokbtqfgwiavlt','ogoisztrzwhmkqdzoczg')
    AND g.enabled_until<=transaction_timestamp()
    AND EXISTS (SELECT FROM pg_namespace WHERE nspname='cv_ops' AND nspowner=current_user::regrole)
    AND j.stage='auth' AND j.state IN ('processing','failed')
    AND j.player IS NOT NULL AND j.proposal IS NULL
    AND j.approved_at IS NOT NULL AND j.approval_session IS NOT NULL AND j.proof_at IS NOT NULL
    AND (j.lease_until IS NULL OR j.lease_until<=transaction_timestamp())
)
SELECT CASE WHEN EXISTS (
  SELECT FROM candidate c
  WHERE NOT EXISTS (SELECT FROM auth.users WHERE id=c.player)
    AND NOT EXISTS (SELECT FROM auth.sessions WHERE user_id=c.player)
    AND NOT EXISTS (SELECT FROM auth.identities WHERE user_id=c.player)
    AND NOT EXISTS (SELECT FROM storage.objects WHERE owner_id=c.player::text OR owner=c.player)
    AND NOT EXISTS (SELECT FROM cv_ops.deletion_requests WHERE player=c.player)
    AND NOT EXISTS (SELECT FROM cv_ops.preservation WHERE player=c.player)
    AND NOT EXISTS (SELECT FROM public.cup_vision_profiles WHERE user_id=c.player)
    AND NOT EXISTS (SELECT FROM public.cup_vision_matches WHERE c.player IN (player_a,player_b,winner_id,forfeit_loser_id))
    AND NOT EXISTS (SELECT FROM public.cv_chat_messages WHERE c.player IN (sender,recipient))
    AND NOT EXISTS (SELECT FROM public.cv_friend_finishes WHERE c.player IN (player,opponent))
    AND NOT EXISTS (SELECT FROM public.cv_friend_presence WHERE c.player IN (player,opponent))
    AND NOT EXISTS (SELECT FROM public.cv_chat_blocks WHERE c.player IN (owner,peer))
    AND NOT EXISTS (SELECT FROM public.cv_chat_reports WHERE reporter=c.player)
    AND NOT EXISTS (SELECT FROM cv_guard.signals WHERE actor=c.player)
    AND NOT EXISTS (SELECT FROM cv_ops.reviews v WHERE by_admin=c.player OR split_part(v.ref,'/',1)=c.player::text)
    AND NOT EXISTS (SELECT FROM cv_guard.budgets WHERE player=c.player)
) THEN 'absence_observed' ELSE 'blocked' END AS observation;
ROLLBACK;
