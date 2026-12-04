begin;

create table study.question_reviews (
  question_id text not null references study.questions(id) on delete cascade,
  content_revision integer not null check (content_revision >= 1),
  status text not null check (status in ('approved', 'needs_fix', 'hold')),
  note text not null default '',
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz not null default now(),
  primary key (question_id, content_revision)
);

alter table study.question_reviews enable row level security;
revoke all on table study.question_reviews from public, anon, authenticated;
grant select, insert, update, delete on table study.question_reviews to study_executor;

create policy question_reviews_admin
  on study.question_reviews
  for all to study_executor
  using ((select study.is_admin()))
  with check ((select study.is_admin()));

create or replace function public.dm_admin_save_question_review(
  question_id text,
  status text,
  note text default '',
  published boolean default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_revision integer;
  current_published boolean;
  clean_note text := btrim(coalesce(note, ''));
  saved_row study.question_reviews%rowtype;
begin
  if not study.is_admin() then
    raise exception '管理者権限が必要です。';
  end if;

  if status not in ('unreviewed', 'approved', 'needs_fix', 'hold') then
    raise exception '不正な検品ステータスです。';
  end if;

  select q.content_revision, q.published
  into current_revision, current_published
  from study.questions q
  where q.id = dm_admin_save_question_review.question_id
  for update;

  if not found then
    raise exception '対象の問題が見つかりません。';
  end if;

  if published is not null and published is distinct from current_published then
    update study.questions q
    set published = dm_admin_save_question_review.published,
        updated_at = now()
    where q.id = dm_admin_save_question_review.question_id;
    current_published := dm_admin_save_question_review.published;
  end if;

  if status = 'unreviewed' then
    delete from study.question_reviews r
    where r.question_id = dm_admin_save_question_review.question_id
      and r.content_revision = current_revision;

    return jsonb_build_object(
      'question_id', dm_admin_save_question_review.question_id,
      'published', current_published,
      'review', jsonb_build_object(
        'status', case when exists (
          select 1 from study.question_reviews h
          where h.question_id = dm_admin_save_question_review.question_id
        ) then 'stale' else 'unreviewed' end,
        'note', '',
        'reviewed_at', null,
        'latest_note', (
          select h.note from study.question_reviews h
          where h.question_id = dm_admin_save_question_review.question_id
          order by h.content_revision desc
          limit 1
        )
      )
    );
  end if;

  insert into study.question_reviews as r
    (question_id, content_revision, status, note, reviewed_by, reviewed_at)
  values
    (dm_admin_save_question_review.question_id, current_revision, dm_admin_save_question_review.status, clean_note, study.request_user_id(), now())
  on conflict on constraint question_reviews_pkey do update set
    status = excluded.status,
    note = excluded.note,
    reviewed_by = excluded.reviewed_by,
    reviewed_at = excluded.reviewed_at
  returning * into saved_row;

  return jsonb_build_object(
    'question_id', saved_row.question_id,
    'published', current_published,
    'review', jsonb_build_object(
      'status', saved_row.status,
      'note', saved_row.note,
      'reviewed_at', saved_row.reviewed_at,
      'latest_note', saved_row.note
    )
  );
end;
$$;

create or replace function public.dm_admin_questions()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'study'
as $$
begin
  if not study.is_admin() then
    raise exception '管理者権限が必要です。';
  end if;

  return (
    select coalesce(jsonb_agg(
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
    ), '[]'::jsonb)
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
  );
end;
$$;

grant create on schema public to study_executor;
alter function public.dm_admin_save_question_review(text, text, text, boolean) owner to study_executor;
alter function public.dm_admin_questions() owner to study_executor;
revoke create on schema public from study_executor;

revoke all on function public.dm_admin_save_question_review(text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.dm_admin_save_question_review(text, text, text, boolean) to authenticated;
revoke all on function public.dm_admin_questions() from public, anon, authenticated;
grant execute on function public.dm_admin_questions() to authenticated;

commit;
