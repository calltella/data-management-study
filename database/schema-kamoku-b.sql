-- データマネジメント試験 科目B（技能）用スキーマ・RLS・RPC定義
-- 既存の科目Aテーブル（study.questions 等）には影響を与えない独立構成。

create table if not exists study.b_categories (
  id text primary key,
  parent_id text references study.b_categories(id),
  code text not null,
  name text not null,
  level int not null check (level between 1 and 2),
  sort_order int not null
);

create table if not exists study.b_cases (
  id text primary key,
  public_id uuid not null default pg_catalog.gen_random_uuid() unique,
  title text not null,
  primary_category_id text not null references study.b_categories(id),
  category_ids text[] not null default '{}',
  origin text not null check (origin in ('ipa_sample', 'ai_original', 'ipa_past')),
  access_tier text not null default 'paid' check (access_tier in ('free', 'paid')),
  source text not null default '',
  estimated_minutes int not null default 5 check (estimated_minutes between 1 and 60),
  difficulty_level smallint not null default 2 check (difficulty_level between 1 and 3),
  difficulty_reason text,
  exam_intent text not null default '',
  related_a_categories text[] not null default '{}',
  scenario_blocks jsonb not null,
  published boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists study.b_questions (
  id text primary key,
  case_id text not null references study.b_cases(id) on delete cascade,
  position int not null default 1,
  question_type text not null check (question_type in ('matrix_combination', 'single_choice')),
  prompt text not null,
  candidates jsonb not null default '[]'::jsonb,
  matrix_columns jsonb not null default '[]'::jsonb,
  choices jsonb not null check (jsonb_array_length(choices) between 2 and 12),
  correct_choice_id int not null,
  explanation jsonb not null,
  unique (case_id, position)
);

create table if not exists study.entitlements (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  product_code text not null,
  status text not null check (status in ('active', 'canceled', 'expired')),
  provider text not null default 'manual' check (provider in ('manual', 'stripe')),
  provider_customer_id text,
  provider_subscription_id text,
  starts_at timestamptz not null default now(),
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists b_cases_published_tier_idx
  on study.b_cases (published, access_tier, id);
create index if not exists b_questions_case_pos_idx
  on study.b_questions (case_id, position);
create index if not exists entitlements_user_product_idx
  on study.entitlements (user_id, product_code, status);

-- 権限付与（API利用者からの直接テーブル操作は不可、study_executor経由のRPCのみ）
revoke all on table study.b_categories, study.b_cases, study.b_questions, study.entitlements
  from public, anon, authenticated;
grant select, insert, update, delete
  on table study.b_categories, study.b_cases, study.b_questions, study.entitlements
  to study_executor;

-- 有料コンテンツ（科目Bオリジナル問題）の閲覧権限判定
-- 現時点では管理者または有効な利用権（entitlements）を持つユーザーのみ許可。
create or replace function study.has_b_paid_access()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    study.is_admin()
    or (
      study.is_active()
      and exists (
        select 1
        from study.entitlements e
        where e.user_id = study.request_user_id()
          and e.product_code = 'dm_b_original'
          and e.status = 'active'
          and e.starts_at <= now()
          and (e.expires_at is null or e.expires_at > now())
      )
    )
$$;
revoke all on function study.has_b_paid_access() from public, anon, authenticated;
grant execute on function study.has_b_paid_access() to study_executor;

-- RLS有効化とポリシー定義
alter table study.b_categories enable row level security;
alter table study.b_cases enable row level security;
alter table study.b_questions enable row level security;
alter table study.entitlements enable row level security;

drop policy if exists b_categories_read on study.b_categories;
create policy b_categories_read
  on study.b_categories for select to study_executor
  using (true);

drop policy if exists b_categories_admin on study.b_categories;
create policy b_categories_admin
  on study.b_categories for all to study_executor
  using ((select study.is_admin()))
  with check ((select study.is_admin()));

drop policy if exists b_cases_read on study.b_cases;
create policy b_cases_read
  on study.b_cases for select to study_executor
  using (
    (published and (access_tier = 'free' or (select study.has_b_paid_access())))
    or (select study.is_admin())
  );

drop policy if exists b_cases_admin on study.b_cases;
create policy b_cases_admin
  on study.b_cases for all to study_executor
  using ((select study.is_admin()))
  with check ((select study.is_admin()));

drop policy if exists b_questions_read on study.b_questions;
create policy b_questions_read
  on study.b_questions for select to study_executor
  using (
    exists (
      select 1 from study.b_cases c
      where c.id = case_id
    )
  );

drop policy if exists b_questions_admin on study.b_questions;
create policy b_questions_admin
  on study.b_questions for all to study_executor
  using ((select study.is_admin()))
  with check ((select study.is_admin()));

drop policy if exists entitlements_own_read on study.entitlements;
create policy entitlements_own_read
  on study.entitlements for select to study_executor
  using (user_id = study.request_user_id() or (select study.is_admin()));

drop policy if exists entitlements_admin on study.entitlements;
create policy entitlements_admin
  on study.entitlements for all to study_executor
  using ((select study.is_admin()))
  with check ((select study.is_admin()));

-- 公開中の有料問題件数のみ返すヘルパー（未購入者へ本文を漏らさず件数案内を行う）
create or replace function study.b_published_paid_count()
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::int
  from study.b_cases
  where published = true and access_tier = 'paid'
$$;
revoke all on function study.b_published_paid_count() from public, anon, authenticated;
grant execute on function study.b_published_paid_count() to study_executor;

-- 科目B カタログ取得RPC（権限のある公開ケースのみ返却。正答・解説は伏せる）
create or replace function public.dm_b_catalog()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'categories', coalesce(
      (select jsonb_agg(to_jsonb(cat) order by cat.sort_order) from study.b_categories cat),
      '[]'::jsonb
    ),
    'cases', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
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
                  order by q.position
                )
                from study.b_questions q
                where q.case_id = c.id
              ),
              '[]'::jsonb
            )
          )
          order by c.id
        )
        from study.b_cases c
        where c.published = true
      ),
      '[]'::jsonb
    ),
    'paid_total_count', study.b_published_paid_count(),
    'has_paid_access', study.has_b_paid_access()
  )
$$;

-- 科目B 正答・解説開示RPC（RLSにより未購入者の有料ケースアクセスを厳格に拒否）
create or replace function public.dm_b_reveal_case(target_case_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c study.b_cases;
  qs jsonb;
begin
  select * into c
  from study.b_cases
  where id = target_case_id;

  if not found then
    raise exception 'この問題は閲覧権限がないか、非公開です。';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', q.id,
        'correct_choice_id', q.correct_choice_id,
        'explanation', q.explanation
      )
      order by q.position
    ),
    '[]'::jsonb
  )
  into qs
  from study.b_questions q
  where q.case_id = c.id;

  return jsonb_build_object('case_id', c.id, 'questions', qs);
end;
$$;

grant create on schema public to study_executor;
alter function public.dm_b_catalog() owner to study_executor;
alter function public.dm_b_reveal_case(text) owner to study_executor;
revoke all on function public.dm_b_catalog() from public, anon, authenticated;
revoke all on function public.dm_b_reveal_case(text) from public, anon, authenticated;
grant execute on function public.dm_b_catalog() to authenticated, anon;
grant execute on function public.dm_b_reveal_case(text) to authenticated, anon;
revoke create on schema public from study_executor;
