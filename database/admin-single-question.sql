create or replace function public.dm_admin_question(question_id text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'study'
as $$
declare
  result jsonb;
begin
  if not study.is_admin() then
    raise exception '管理者権限が必要です。';
  end if;

  select
    study.question_json(q, true)
    || jsonb_build_object(
      'rating_count', ratings.total,
      'rating_average', ratings.average,
      'created_at', q.created_at,
      'updated_at', q.updated_at,
      'content_revision', q.content_revision,
      'review', jsonb_build_object(
        'status', coalesce(r.status, case when prev_review.question_id is not null then 'stale' else 'unreviewed' end),
        'note', coalesce(r.note, ''),
        'reviewed_at', r.reviewed_at,
        'latest_note', coalesce(r.note, prev_review.note, '')
      )
    )
    || case when q.origin = 'ai_original' then jsonb_build_object(
      'difficulty_assessment', jsonb_build_object(
        'level', a.difficulty,
        'status', coalesce(a.status, case when exists (
          select 1 from study.question_difficulty_assessments history
          where history.question_id = q.id
        ) then 'stale' else 'unassessed' end),
        'reason', a.reason,
        'model', a.model,
        'rubric_version', a.rubric_version,
        'assessed_at', a.assessed_at
      )
    ) else '{}'::jsonb end
  into result
  from study.questions q
  left join study.question_difficulty_assessments a
    on a.question_id = q.id and a.content_revision = q.content_revision
  left join study.question_reviews r
    on r.question_id = q.id and r.content_revision = q.content_revision
  left join lateral (
    select h.question_id, h.note
    from study.question_reviews h
    where h.question_id = q.id
    order by h.content_revision desc
    limit 1
  ) prev_review on r.question_id is null
  cross join lateral (
    select count(*) as total, avg(rt.stars) as average
    from study.ratings rt
    where rt.question_id = q.id
  ) ratings
  where q.id = dm_admin_question.question_id;

  if result is null then
    raise exception '問題が見つかりません。';
  end if;

  return result;
end;
$$;

grant create on schema public to study_executor;
alter function public.dm_admin_question(text) owner to study_executor;
revoke create on schema public from study_executor;

revoke all on function public.dm_admin_question(text) from public, anon, authenticated;
grant execute on function public.dm_admin_question(text) to authenticated;
