create table if not exists study.glossary_terms (
  id text primary key,
  term text not null,
  reading text not null default '',
  english text not null default '',
  category_id text not null references study.categories(id),
  importance text not null default 'core' check (importance in ('core', 'related')),
  short_definition text not null,
  detail_markdown text not null default '',
  diagram_key text null check (
    diagram_key is null
    or diagram_key ~ '^explanation-diagrams/[a-zA-Z0-9_.-]+\.(?:png|jpe?g|webp)$'
  ),
  related_term_ids text[] not null default '{}',
  sort_order integer not null default 0,
  published boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists glossary_terms_category_sort_idx
  on study.glossary_terms (category_id, sort_order, id);

alter table study.glossary_terms enable row level security;
grant select, insert, update, delete on study.glossary_terms to study_executor;

drop policy if exists glossary_terms_read on study.glossary_terms;
create policy glossary_terms_read on study.glossary_terms
  for select to study_executor
  using ((published and study.is_active()) or study.is_admin());

drop policy if exists glossary_terms_admin on study.glossary_terms;
create policy glossary_terms_admin on study.glossary_terms
  for all to study_executor
  using (study.is_admin())
  with check (study.is_admin());

create or replace function public.dm_glossary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not study.is_active() then
    raise exception 'ログインが必要です。';
  end if;
  return jsonb_build_object(
    'categories', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', c.id, 'name', c.name)
        order by c.id
      )
      from study.categories c
      where c.level = 1 and c.id like 'DM-A-%'
    ), '[]'::jsonb),
    'terms', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', g.id,
          'term', g.term,
          'reading', g.reading,
          'english', g.english,
          'category_id', g.category_id,
          'importance', g.importance,
          'short_definition', g.short_definition,
          'detail_markdown', g.detail_markdown,
          'diagram_key', g.diagram_key,
          'related_term_ids', g.related_term_ids,
          'sort_order', g.sort_order
        )
        order by g.category_id, g.sort_order, g.id
      )
      from study.glossary_terms g
      where g.published
    ), '[]'::jsonb)
  );
end
$$;

grant create on schema public to study_executor;
alter function public.dm_glossary() owner to study_executor;
revoke create on schema public from study_executor;

revoke all on function public.dm_glossary() from public, anon, authenticated;
grant execute on function public.dm_glossary() to authenticated;
