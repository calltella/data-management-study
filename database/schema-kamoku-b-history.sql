-- データマネジメント試験 科目B（有料問題のみ）学習履歴・中断再開用スキーマ・RLS・RPC
-- 前提: database/schema.sql および database/schema-kamoku-b.sql が適用済みであること。

create table if not exists study.b_exercises (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'active' check (status in ('active', 'completed', 'replaced')),
  show_timer boolean not null default true,
  enable_slot_filter boolean not null default true,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create unique index if not exists one_active_b_exercise
  on study.b_exercises (user_id)
  where status = 'active';

create table if not exists study.b_exercise_items (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  sequence bigint generated always as identity unique,
  exercise_id uuid not null references study.b_exercises(id) on delete cascade,
  case_id text not null references study.b_cases(id) on delete cascade,
  position int not null,
  elapsed_seconds int not null default 0 check (elapsed_seconds >= 0),
  unique (exercise_id, case_id),
  unique (exercise_id, position)
);

create table if not exists study.b_answers (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  sequence bigint generated always as identity unique,
  item_id uuid not null references study.b_exercise_items(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  case_id text not null references study.b_cases(id) on delete cascade,
  question_id text not null references study.b_questions(id) on delete cascade,
  selected_choice_id int not null,
  correct_choice_id int not null,
  correct boolean not null,
  elapsed_seconds int check (elapsed_seconds is null or elapsed_seconds >= 0),
  used_reveal_before_answer boolean not null default false,
  answered_at timestamptz not null default now(),
  unique (item_id, question_id)
);

create table if not exists study.b_latest (
  user_id uuid not null references auth.users(id) on delete cascade,
  question_id text not null references study.b_questions(id) on delete cascade,
  case_id text not null references study.b_cases(id) on delete cascade,
  last_correct boolean not null,
  last_elapsed_seconds int check (last_elapsed_seconds is null or last_elapsed_seconds >= 0),
  attempt_count int not null default 1 check (attempt_count >= 1),
  correct_count int not null default 0 check (correct_count >= 0),
  last_answered_at timestamptz not null default now(),
  primary key (user_id, question_id)
);

create index if not exists b_exercises_owner_idx on study.b_exercises (user_id);
create index if not exists b_exercise_items_ex_pos_idx on study.b_exercise_items (exercise_id, position);
create index if not exists b_answers_user_seq_idx on study.b_answers (user_id, sequence desc);
create index if not exists b_answers_user_case_idx on study.b_answers (user_id, case_id, sequence desc);
create index if not exists b_latest_user_case_idx on study.b_latest (user_id, case_id);

-- 権限付与（直接アクセス不可、study_executor経由のRPCのみ）
revoke all on table study.b_exercises, study.b_exercise_items, study.b_answers, study.b_latest
  from public, anon, authenticated;
grant select, insert, update, delete
  on table study.b_exercises, study.b_exercise_items, study.b_answers, study.b_latest
  to study_executor;
grant usage, select on all sequences in schema study to study_executor;

-- RLS有効化とポリシー定義
alter table study.b_exercises enable row level security;
alter table study.b_exercise_items enable row level security;
alter table study.b_answers enable row level security;
alter table study.b_latest enable row level security;

drop policy if exists b_exercises_own on study.b_exercises;
create policy b_exercises_own
  on study.b_exercises for all to study_executor
  using (user_id = study.request_user_id() and (select study.is_active()))
  with check (user_id = study.request_user_id() and (select study.is_active()));

drop policy if exists b_exercise_items_own on study.b_exercise_items;
create policy b_exercise_items_own
  on study.b_exercise_items for all to study_executor
  using (exists (select 1 from study.b_exercises e where e.id = exercise_id))
  with check (exists (select 1 from study.b_exercises e where e.id = exercise_id));

drop policy if exists b_answers_own on study.b_answers;
create policy b_answers_own
  on study.b_answers for all to study_executor
  using (user_id = study.request_user_id() and (select study.is_active()))
  with check (user_id = study.request_user_id() and (select study.is_active()));

drop policy if exists b_latest_own on study.b_latest;
create policy b_latest_own
  on study.b_latest for all to study_executor
  using (user_id = study.request_user_id() and (select study.is_active()))
  with check (user_id = study.request_user_id() and (select study.is_active()));

-- 演習セッションJSON構築ヘルパー（回答済み設問のみ正答・解説を含める）
create or replace function study.b_exercise_json(eid uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'id', e.id,
    'show_timer', e.show_timer,
    'enable_slot_filter', e.enable_slot_filter,
    'items', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', i.id,
            'elapsed_seconds', i.elapsed_seconds,
            'case_data', jsonb_build_object(
              'id', c.id,
              'public_id', c.public_id,
              'title', c.title,
              'primary_category_id', c.primary_category_id,
              'category_ids', to_jsonb(c.category_ids),
              'origin', c.origin,
              'access_tier', c.access_tier,
              'source', c.source,
              'estimated_minutes', c.estimated_minutes,
              'difficulty_level', c.difficulty_level,
              'difficulty_reason', c.difficulty_reason,
              'exam_intent', c.exam_intent,
              'related_a_categories', to_jsonb(c.related_a_categories),
              'scenario_blocks', c.scenario_blocks,
              'published', c.published,
              'questions', coalesce(
                (
                  select jsonb_agg(
                    jsonb_build_object(
                      'id', q.id,
                      'position', q.position,
                      'question_type', q.question_type,
                      'prompt', q.prompt,
                      'candidates', q.candidates,
                      'matrix_columns', q.matrix_columns,
                      'choices', q.choices
                    )
                    || case
                      when exists (
                        select 1 from study.b_answers a
                        where a.item_id = i.id and a.question_id = q.id
                      )
                      then jsonb_build_object(
                        'correct_choice_id', q.correct_choice_id,
                        'explanation', q.explanation
                      )
                      else '{}'::jsonb
                    end
                    order by q.position
                  )
                  from study.b_questions q
                  where q.case_id = c.id
                ),
                '[]'::jsonb
              )
            ),
            'answers', coalesce(
              (
                select jsonb_object_agg(
                  a.question_id,
                  jsonb_build_object(
                    'question_id', a.question_id,
                    'selected_choice_id', a.selected_choice_id,
                    'correct', a.correct,
                    'elapsed_seconds', a.elapsed_seconds,
                    'used_reveal_before_answer', a.used_reveal_before_answer
                  )
                )
                from study.b_answers a
                where a.item_id = i.id
              ),
              '{}'::jsonb
            )
          )
          order by i.position
        )
        from study.b_exercise_items i
        join study.b_cases c on c.id = i.case_id
        where i.exercise_id = e.id
      ),
      '[]'::jsonb
    )
  )
  from study.b_exercises e
  where e.id = eid and e.user_id = study.request_user_id()
$$;
revoke all on function study.b_exercise_json(uuid) from public, anon, authenticated;
grant execute on function study.b_exercise_json(uuid) to study_executor;

-- 科目B 有料問題 演習開始RPC
create or replace function public.dm_b_start_exercise(
  target_case_ids text[],
  p_show_timer boolean default true,
  p_enable_slot_filter boolean default true,
  replace_existing boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  eid uuid;
  cid text;
  pos int := 0;
  valid_ids text[];
begin
  if not study.has_b_paid_access() then
    raise exception '有料問題の演習履歴保存には利用権限が必要です。';
  end if;
  if target_case_ids is null or cardinality(target_case_ids) = 0 then
    raise exception '出題する問題を1問以上選択してください。';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(study.request_user_id()::text, 2));

  if exists (
    select 1 from study.b_exercises
    where user_id = study.request_user_id() and status = 'active'
  ) and not replace_existing then
    raise exception '中断中の科目B演習があります。再開するか、新しく開始してください。';
  end if;

  -- 有料かつ公開中のケースのみ許可（指定順を維持）
  select array_agg(u.cid order by u.ord)
  into valid_ids
  from unnest(target_case_ids) with ordinality as u(cid, ord)
  join study.b_cases c on c.id = u.cid
  where c.published = true and c.access_tier = 'paid';

  if valid_ids is null or cardinality(valid_ids) <> cardinality(target_case_ids) then
    raise exception '履歴保存の対象は公開中の有料問題のみです。';
  end if;

  update study.b_exercises
  set status = 'replaced'
  where user_id = study.request_user_id() and status = 'active';

  insert into study.b_exercises (user_id, show_timer, enable_slot_filter)
  values (study.request_user_id(), coalesce(p_show_timer, true), coalesce(p_enable_slot_filter, true))
  returning id into eid;

  foreach cid in array valid_ids loop
    pos := pos + 1;
    insert into study.b_exercise_items (exercise_id, case_id, position)
    values (eid, cid, pos);
  end loop;

  return study.b_exercise_json(eid);
end;
$$;

-- 科目B 中断中演習の取得RPC
create or replace function public.dm_b_active_exercise()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select study.b_exercise_json(e.id)
  from study.b_exercises e
  where e.user_id = study.request_user_id()
    and e.status = 'active'
  limit 1
$$;

-- 科目B 中断時の経過秒数保存RPC
create or replace function public.dm_b_suspend_exercise(
  p_item_id uuid,
  p_elapsed_seconds int default 0
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not study.has_b_paid_access() then
    raise exception 'ログインが必要です。';
  end if;
  update study.b_exercise_items i
  set elapsed_seconds = greatest(0, coalesce(p_elapsed_seconds, 0))
  from study.b_exercises e
  where i.id = p_item_id
    and i.exercise_id = e.id
    and e.user_id = study.request_user_id()
    and e.status = 'active';
end;
$$;

-- 科目B 設問回答の記録・採点RPC（有料問題のみ）
create or replace function public.dm_b_submit_answer(
  p_item_id uuid,
  p_question_id text,
  p_selected_choice_id int,
  p_elapsed_seconds int default null,
  p_used_reveal boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  it study.b_exercise_items;
  c study.b_cases;
  q study.b_questions;
  a study.b_answers;
  safe_elapsed int;
begin
  if not study.has_b_paid_access() then
    raise exception '有料問題の回答保存には利用権限が必要です。';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(study.request_user_id()::text, 2));

  select * into it from study.b_exercise_items where id = p_item_id;
  if not found then
    raise exception '対象の演習アイテムが見つかりません。';
  end if;

  select * into c from study.b_cases where id = it.case_id and access_tier = 'paid';
  if not found then
    raise exception '履歴保存の対象は有料問題のみです。';
  end if;

  select * into q from study.b_questions where id = p_question_id and case_id = c.id;
  if not found then
    raise exception '対象の設問が見つかりません。';
  end if;

  select * into a
  from study.b_answers
  where item_id = p_item_id and question_id = p_question_id;

  if not found then
    if not exists (
      select 1 from jsonb_array_elements(q.choices) ch
      where (ch->>'id')::int = p_selected_choice_id
    ) then
      raise exception '選択肢が不正です。';
    end if;

    safe_elapsed := case
      when p_elapsed_seconds is null then null
      else greatest(0, p_elapsed_seconds)
    end;

    insert into study.b_answers (
      item_id, user_id, case_id, question_id,
      selected_choice_id, correct_choice_id, correct,
      elapsed_seconds, used_reveal_before_answer
    )
    values (
      it.id, study.request_user_id(), c.id, q.id,
      p_selected_choice_id, q.correct_choice_id, (p_selected_choice_id = q.correct_choice_id),
      safe_elapsed, coalesce(p_used_reveal, false)
    )
    returning * into a;

    -- 回答完了時点でアイテムの途中経過秒数はリセット（次設問区間へ備える）
    update study.b_exercise_items set elapsed_seconds = 0 where id = it.id;

    insert into study.b_latest (
      user_id, question_id, case_id,
      last_correct, last_elapsed_seconds,
      attempt_count, correct_count, last_answered_at
    )
    values (
      study.request_user_id(), q.id, c.id,
      a.correct, a.elapsed_seconds,
      1, case when a.correct then 1 else 0 end, a.answered_at
    )
    on conflict (user_id, question_id) do update set
      last_correct = excluded.last_correct,
      last_elapsed_seconds = excluded.last_elapsed_seconds,
      attempt_count = study.b_latest.attempt_count + 1,
      correct_count = study.b_latest.correct_count + case when excluded.last_correct then 1 else 0 end,
      last_answered_at = excluded.last_answered_at;
  end if;

  -- 当該演習内の全ケース・全設問が回答済みなら完了にする
  if not exists (
    select 1
    from study.b_exercise_items xi
    join study.b_questions xq on xq.case_id = xi.case_id
    where xi.exercise_id = it.exercise_id
      and not exists (
        select 1 from study.b_answers xa
        where xa.item_id = xi.id and xa.question_id = xq.id
      )
  ) then
    update study.b_exercises
    set status = 'completed', completed_at = now()
    where id = it.exercise_id;
  end if;

  return jsonb_build_object(
    'question_id', a.question_id,
    'selected_choice_id', a.selected_choice_id,
    'correct_choice_id', a.correct_choice_id,
    'correct', a.correct,
    'elapsed_seconds', a.elapsed_seconds,
    'used_reveal_before_answer', a.used_reveal_before_answer,
    'explanation', q.explanation
  );
end;
$$;

-- 科目B 出題条件画面向け：有料ケースごとの最新学習ステータス取得RPC
create or replace function public.dm_b_latest_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'has_active_exercise', exists (
      select 1 from study.b_exercises
      where user_id = study.request_user_id() and status = 'active'
    ),
    'cases', coalesce(
      (
        select jsonb_object_agg(
          t.case_id,
          jsonb_build_object(
            'answered_questions', t.answered_questions,
            'total_questions', t.total_questions,
            'all_correct', t.all_correct,
            'attempt_count', t.max_attempts,
            'last_elapsed_seconds', t.total_elapsed,
            'last_answered_at', t.last_answered_at
          )
        )
        from (
          select
            c.id as case_id,
            count(l.question_id)::int as answered_questions,
            count(q.id)::int as total_questions,
            (count(l.question_id) = count(q.id) and bool_and(coalesce(l.last_correct, false))) as all_correct,
            coalesce(max(l.attempt_count), 0)::int as max_attempts,
            case
              when count(l.last_elapsed_seconds) > 0 then sum(l.last_elapsed_seconds)::int
              else null
            end as total_elapsed,
            max(l.last_answered_at) as last_answered_at
          from study.b_cases c
          join study.b_questions q on q.case_id = c.id
          left join study.b_latest l
            on l.question_id = q.id and l.user_id = study.request_user_id()
          where c.published = true and c.access_tier = 'paid'
          group by c.id
          having count(l.question_id) > 0
        ) t
      ),
      '{}'::jsonb
    )
  )
$$;

-- 科目B 学習履歴取得RPC
create or replace function public.dm_b_history(page_number int default 0)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'answers', coalesce(
      (
        select jsonb_agg(row_data order by seq desc)
        from (
          select
            a.sequence as seq,
            jsonb_build_object(
              'id', a.id,
              'case_id', a.case_id,
              'case_title', c.title,
              'question_id', a.question_id,
              'question_position', q.position,
              'total_questions', (select count(*)::int from study.b_questions q2 where q2.case_id = c.id),
              'primary_category_id', c.primary_category_id,
              'selected_choice_id', a.selected_choice_id,
              'correct_choice_id', a.correct_choice_id,
              'correct', a.correct,
              'elapsed_seconds', a.elapsed_seconds,
              'used_reveal_before_answer', a.used_reveal_before_answer,
              'answered_at', a.answered_at
            ) as row_data
          from study.b_answers a
          join study.b_cases c on c.id = a.case_id
          join study.b_questions q on q.id = a.question_id
          where a.user_id = study.request_user_id()
          order by a.sequence desc
          limit 50 offset greatest(0, least(page_number, 10000)) * 50
        ) x
      ),
      '[]'::jsonb
    ),
    'summary', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'category_id', cat.id,
            'code', cat.code,
            'name', cat.name,
            'answered', s.answered,
            'correct', s.correct,
            'avg_elapsed_seconds', s.avg_elapsed_seconds
          )
          order by cat.sort_order
        )
        from (
          select
            coalesce(cat_sub.parent_id, cat_sub.id) as major_id,
            count(*)::int as answered,
            count(*) filter (where a.correct)::int as correct,
            round(avg(a.elapsed_seconds))::int as avg_elapsed_seconds
          from study.b_answers a
          join study.b_cases c on c.id = a.case_id
          join study.b_categories cat_sub on cat_sub.id = c.primary_category_id
          where a.user_id = study.request_user_id()
          group by coalesce(cat_sub.parent_id, cat_sub.id)
        ) s
        join study.b_categories cat on cat.id = s.major_id
      ),
      '[]'::jsonb
    )
  )
$$;

-- 既存の履歴リセット・アカウント削除に科目Bテーブルも含める
create or replace function public.dm_reset_history()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not study.is_active() then raise exception 'ログインが必要です。'; end if;
  perform pg_advisory_xact_lock(hashtextextended(study.request_user_id()::text, 0));
  delete from study.latest where user_id = study.request_user_id();
  delete from study.exercises where user_id = study.request_user_id();
  delete from study.b_latest where user_id = study.request_user_id();
  delete from study.b_exercises where user_id = study.request_user_id();
end;
$$;

create or replace function public.dm_prepare_account_deletion()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if study.request_user_id() is null then raise exception 'ログインが必要です。'; end if;
  perform pg_advisory_xact_lock(hashtextextended(study.request_user_id()::text, 0));
  delete from study.latest where user_id = study.request_user_id();
  delete from study.ratings where user_id = study.request_user_id();
  delete from study.exercises where user_id = study.request_user_id();
  delete from study.b_latest where user_id = study.request_user_id();
  delete from study.b_exercises where user_id = study.request_user_id();
  insert into study.accounts(user_id, blocked) values (study.request_user_id(), true)
    on conflict (user_id) do update set blocked = true;
end;
$$;

grant create on schema public to study_executor;
alter function public.dm_b_start_exercise(text[], boolean, boolean, boolean) owner to study_executor;
alter function public.dm_b_active_exercise() owner to study_executor;
alter function public.dm_b_suspend_exercise(uuid, int) owner to study_executor;
alter function public.dm_b_submit_answer(uuid, text, int, int, boolean) owner to study_executor;
alter function public.dm_b_latest_status() owner to study_executor;
alter function public.dm_b_history(int) owner to study_executor;
alter function public.dm_reset_history() owner to study_executor;
alter function public.dm_prepare_account_deletion() owner to study_executor;

revoke all on function public.dm_b_start_exercise(text[], boolean, boolean, boolean) from public, anon, authenticated;
revoke all on function public.dm_b_active_exercise() from public, anon, authenticated;
revoke all on function public.dm_b_suspend_exercise(uuid, int) from public, anon, authenticated;
revoke all on function public.dm_b_submit_answer(uuid, text, int, int, boolean) from public, anon, authenticated;
revoke all on function public.dm_b_latest_status() from public, anon, authenticated;
revoke all on function public.dm_b_history(int) from public, anon, authenticated;
revoke all on function public.dm_reset_history() from public, anon, authenticated;
revoke all on function public.dm_prepare_account_deletion() from public, anon, authenticated;

grant execute on function public.dm_b_start_exercise(text[], boolean, boolean, boolean) to authenticated;
grant execute on function public.dm_b_active_exercise() to authenticated;
grant execute on function public.dm_b_suspend_exercise(uuid, int) to authenticated;
grant execute on function public.dm_b_submit_answer(uuid, text, int, int, boolean) to authenticated;
grant execute on function public.dm_b_latest_status() to authenticated;
grant execute on function public.dm_b_history(int) to authenticated;
grant execute on function public.dm_reset_history() to authenticated;
grant execute on function public.dm_prepare_account_deletion() to authenticated;
revoke create on schema public from study_executor;
