-- 科目Aの出題開始RPCに random_order 引数を追加する（デフォルト false）。
begin;

create or replace function public.dm_start_exercise(
  category_ids text[],
  question_count int,
  wrong_only boolean,
  shuffle_choices boolean,
  replace_existing boolean,
  question_origins text[],
  random_order boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  eid uuid;
  ids text[];
  qid text;
  ord int[];
  pos int := 0;
begin
  if not study.is_active() then raise exception 'ログインが必要です。'; end if;
  if question_count is null or question_count < 0 or question_count > 100 then
    raise exception '出題数は1〜100問、または全部で指定してください。';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(study.request_user_id()::text, 0));
  if exists(
    select 1 from study.exercises
    where user_id = study.request_user_id() and status = 'active'
  ) and not replace_existing then
    raise exception '中断中の演習があります。再開するか、置き換えを選択してください。';
  end if;

  with recursive selected as (
    select id from study.categories where id = any(category_ids)
    union all
    select c.id from study.categories c join selected s on c.parent_id = s.id
  )
  select array_agg(
    ordered.id
    order by
      case when coalesce(random_order, false) then 0 else ordered.priority end,
      case when coalesce(random_order, false) then null::timestamptz else ordered.answered_at_order end asc nulls last,
      ordered.draw
  )
  into ids
  from (
    select
      candidate.id,
      candidate.priority,
      candidate.answered_at_order,
      candidate.draw
    from (
      select
        q.id,
        case when last_answer.correct is null then 0
             when last_answer.correct = false then 1
             else 2 end as priority,
        case when last_answer.correct is true then ans.answered_at else null end as answered_at_order,
        random() as draw
      from study.questions q
      left join study.latest last_answer
        on last_answer.question_id = q.id and last_answer.user_id = study.request_user_id()
      left join lateral (
        select a.answered_at
        from study.answers a
        where a.user_id = study.request_user_id()
          and a.question_id = q.id
        order by a.sequence desc
        limit 1
      ) ans on last_answer.correct is true
      where q.published
        and q.origin = any(question_origins)
        and (cardinality(category_ids) = 0 or q.category_id in (select id from selected))
        and (not wrong_only or last_answer.correct is false)
    ) candidate
    order by
      case when coalesce(random_order, false) then 0 else candidate.priority end,
      case when coalesce(random_order, false) then null::timestamptz else candidate.answered_at_order end asc nulls last,
      candidate.draw
    limit case when question_count = 0 then null else question_count end
  ) ordered;

  if ids is null then raise exception '条件に合う問題がありません。'; end if;

  update study.exercises set status = 'replaced'
  where user_id = study.request_user_id() and status = 'active';

  insert into study.exercises(user_id, requested)
  values(
    study.request_user_id(),
    case when question_count = 0 then cardinality(ids) else question_count end
  )
  returning id into eid;

  foreach qid in array ids loop
    pos := pos + 1;
    if shuffle_choices then
      select array_agg(n order by random()) into ord from generate_series(1, 4) n;
    else
      ord := array[1, 2, 3, 4];
    end if;
    insert into study.items(exercise_id, question_id, position, choice_order)
    values(eid, qid, pos, ord);
  end loop;

  return study.exercise_json(eid);
end $$;

grant create on schema public to study_executor;
alter function public.dm_start_exercise(text[], integer, boolean, boolean, boolean, text[], boolean) owner to study_executor;
revoke all on function public.dm_start_exercise(text[], integer, boolean, boolean, boolean, text[], boolean) from public, anon, authenticated;
grant execute on function public.dm_start_exercise(text[], integer, boolean, boolean, boolean, text[], boolean) to authenticated;
revoke create on schema public from study_executor;

create or replace function public.dm_start_exercise(
  category_ids text[],
  question_count int,
  wrong_only boolean,
  shuffle_choices boolean,
  replace_existing boolean,
  question_origins text[]
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select public.dm_start_exercise(
    category_ids, question_count, wrong_only, shuffle_choices,
    replace_existing, question_origins, false
  )
$$;

commit;
