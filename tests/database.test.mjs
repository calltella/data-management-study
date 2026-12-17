import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { demoQuestions } from "../src/demo.ts";
import { questionLikelihood } from "../src/client/question-likelihood.ts";
import { supplementalChoiceExplanations } from "../src/client/choice-explanations.ts";
const user1 = "11111111-1111-4111-8111-111111111111",
  user2 = "22222222-2222-4222-8222-222222222222";
test("RLS、重複回答、最新順序、リセット、削除後のJWTを検証", async () => {
  const db = new PGlite();
  await db.exec(
    `create schema auth;create role anon;create role authenticated;revoke all on schema auth from public;grant usage on schema auth to authenticated;create table auth.users(id uuid primary key,raw_app_meta_data jsonb default '{}');alter table auth.users enable row level security;create function auth.uid()returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;insert into auth.users(id)values('${user1}'),('${user2}');`,
  );
  await db.exec(await readFile("database/schema.sql", "utf8"));
  await db.exec(await readFile("database/exercise-previous-answer.sql", "utf8"));
  await db.exec(await readFile("database/exercise-answer-history.sql", "utf8"));
  await db.exec(await readFile("database/exercise-answer-priority.sql", "utf8"));
  await db.exec(await readFile("database/exercise-question-origins.sql", "utf8"));
  await db.exec(await readFile("database/seed.sql", "utf8"));
  const additions = [
    ...JSON.parse(await readFile("database/questions-2024.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-ipa-sample.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-2023.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-2022-and-ai.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-2021.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-2019-2020.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-2018-2019-and-ai.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-2017.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-2016.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-dm-a-coverage.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-2009-2015.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-dm-a-priority.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-dm-a-db-and-law.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-dm-a-trial.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-dm-a-ethics.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-dm-a-privacy.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-dm-a-data-management.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-dm-a-security.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-dm-a-analysis-and-ai.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-dm-a-mixed-02.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-dm-a-database-models.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-dm-a-catalog-governance.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-dm-a-pipelines-and-warehouses.json", "utf8")),
    ...JSON.parse(await readFile("database/questions-dm-a-impact-rca-observability.json", "utf8")),
  ];
  assert.equal(additions.length, 205);
  assert.equal((await db.query("select count(*)::int as n from study.questions")).rows[0].n, 223);
  await db.exec(await readFile("database/questions-2023.sql", "utf8"));
  await db.exec(await readFile("database/questions-2022-and-ai.sql", "utf8"));
  await db.exec(await readFile("database/questions-2021.sql", "utf8"));
  await db.exec(await readFile("database/questions-2019-2020.sql", "utf8"));
  await db.exec(await readFile("database/questions-2018-2019-and-ai.sql", "utf8"));
  await db.exec(await readFile("database/questions-2017.sql", "utf8"));
  await db.exec(await readFile("database/questions-2016.sql", "utf8"));
  await db.exec(await readFile("database/questions-dm-a-coverage.sql", "utf8"));
  await db.exec(await readFile("database/questions-2009-2015.sql", "utf8"));
  await db.exec(await readFile("database/questions-dm-a-priority.sql", "utf8"));
  await db.exec(await readFile("database/questions-dm-a-db-and-law.sql", "utf8"));
  await db.exec(await readFile("database/questions-dm-a-trial.sql", "utf8"));
  await db.exec(await readFile("database/questions-dm-a-ethics.sql", "utf8"));
  await db.exec(await readFile("database/questions-dm-a-privacy.sql", "utf8"));
  await db.exec(await readFile("database/questions-dm-a-data-management.sql", "utf8"));
  await db.exec(await readFile("database/questions-dm-a-security.sql", "utf8"));
  await db.exec(await readFile("database/questions-dm-a-analysis-and-ai.sql", "utf8"));
  await db.exec(await readFile("database/questions-dm-a-mixed-02.sql", "utf8"));
  await db.exec(await readFile("database/questions-dm-a-database-models.sql", "utf8"));
  await db.exec(await readFile("database/questions-dm-a-catalog-governance.sql", "utf8"));
  await db.exec(await readFile("database/questions-dm-a-pipelines-and-warehouses.sql", "utf8"));
  await db.exec(await readFile("database/questions-dm-a-impact-rca-observability.sql", "utf8"));
  assert.equal((await db.query("select count(*)::int as n from study.questions")).rows[0].n, 223);
  const allQuestions = (await db.query("select id, choices from study.questions")).rows;
  for (const question of [...allQuestions, ...demoQuestions]) {
    const assessment = questionLikelihood[question.id];
    assert.ok(assessment, `${question.id} に出題可能性の評価が必要です`);
    assert.ok(Number.isInteger(assessment[0]) && assessment[0] >= 1 && assessment[0] <= 5);
    assert.ok(assessment[1].trim());
    for (const choice of question.choices) {
      assert.ok(
        choice.explanation?.trim() || supplementalChoiceExplanations[question.id]?.[choice.body]?.trim(),
        `${question.id} の選択肢 ${choice.id} に個別解説が必要です`,
      );
    }
  }
  for (const question of additions) {
    const saved = (await db.query("select * from study.questions where id=$1", [question.id])).rows[0];
    assert.equal(saved.correct, question.correct);
    assert.deepEqual(saved.choices, question.choices);
    if ("asset_key" in question) assert.equal(saved.asset_key, question.asset_key);
    assert.equal(saved.body, question.body);
    assert.equal(saved.category_id, question.category_id);
    assert.equal(saved.published, true);
    if (question.origin === "ipa_past" || question.origin === "ipa_sample")
      assert.equal(question.reference.question_pdf.startsWith("https://www.ipa.go.jp/"), true);
    assert.equal(saved.body.includes("，") || saved.explanation.includes("，") || JSON.stringify(saved.choices).includes("，"), false);
  }
  // DB経由の今後の編集でも統一され、数値の桁区切りは変わらない。
  await db.exec("begin; update study.questions set body='例，金額1,000円。', explanation='説明，確認。', choices=jsonb_set(choices,'{0,body}',to_jsonb('選択肢，確認。'::text)) where id='DMQ-0017';");
  const normalized = (await db.query("select body,explanation,choices from study.questions where id='DMQ-0017'")).rows[0];
  assert.equal(normalized.body, "例、金額1,000円。");
  assert.equal(normalized.explanation, "説明、確認。");
  assert.equal(normalized.choices[0].body, "選択肢、確認。");
  await db.exec("rollback;");

  assert.equal((await db.query("select has_schema_privilege('study_executor','auth','usage') as allowed")).rows[0].allowed,false);
  assert.equal((await db.query("select rolbypassrls from pg_roles where rolname='study_executor'")).rows[0].rolbypassrls,false);
  const select = async (q, args = []) => (await db.query(q, args)).rows;
  const as = async (id) => {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
    await db.exec("set role authenticated");
  };
  await db.exec(await readFile("database/question-difficulty-assessments.sql", "utf8"));
  await db.exec(await readFile("database/admin-question-difficulty-display.sql", "utf8"));
  const admin = "33333333-3333-4333-8333-333333333333";
  await select("insert into auth.users(id,raw_app_meta_data) values ($1, $2::jsonb)", [
    admin, JSON.stringify({ dm_study_admin: true }),
  ]);
  const getDifficulty = async (id = "DMQ-0212") =>
    (await select("select public.dm_admin_question_difficulty($1) as data", [id]))[0].data;
  const saveDifficulty = (revision, level, status = "ready", timestamp = "2026-11-22T00:00:00Z", id = "DMQ-0212") =>
    select("select public.dm_admin_save_question_difficulty($1,$2,$3,$4,$5,$6,$7,$8)", [
      id, revision, level, status, "集計の順序を判断する", "model", "v1", timestamp,
    ]);

  await as(user1);
  await assert.rejects(() => getDifficulty(), /管理者権限/);
  await assert.rejects(() => saveDifficulty(1, 2), /管理者権限/);
  await assert.rejects(() => select("select * from study.question_difficulty_assessments"), /permission denied/);
  await as(admin);
  const initial = await getDifficulty();
  assert.equal(initial.question.content_revision, 1);
  assert.equal(initial.status, "unassessed");
  assert.deepEqual(initial.assessments, []);
  await assert.rejects(() => saveDifficulty(1, 2, "ready", undefined, "DMQ-0037"), /対象のAI作成問題/);
  await assert.rejects(() => saveDifficulty(1, null), /check constraint/);
  await saveDifficulty(1, null, "needs_review");
  assert.equal((await getDifficulty()).status, "needs_review");
  await saveDifficulty(1, 2);
  await saveDifficulty(1, 2);
  await assert.rejects(() => saveDifficulty(1, 3, "needs_review"), /既に保存/);
  assert.equal((await getDifficulty()).status, "ready");
  assert.equal((await getDifficulty()).assessments[0].difficulty, 2);
  const adminList = async () => (await select("select public.dm_admin_questions() as data"))[0].data;
  const listedAssessment = (await adminList()).find(({ id }) => id === "DMQ-0212").difficulty_assessment;
  assert.equal(listedAssessment.level, 2);
  assert.equal(listedAssessment.status, "ready");
  assert.equal(listedAssessment.reason, "集計の順序を判断する");
  assert.equal((await adminList()).find(({ id }) => id === "DMQ-0037").difficulty_assessment, undefined);

  await select("select public.dm_admin_save_question($1::jsonb)", [
    JSON.stringify({ ...initial.question, published: false }),
  ]);
  assert.equal((await getDifficulty()).question.content_revision, 1);
  await select("select public.dm_admin_save_question($1::jsonb)", [
    JSON.stringify({ ...initial.question, body: "改稿，確認。" }),
  ]);
  assert.equal((await getDifficulty()).status, "stale");
  const staleAssessment = (await adminList()).find(({ id }) => id === "DMQ-0212").difficulty_assessment;
  assert.equal(staleAssessment.status, "stale");
  assert.equal(staleAssessment.level, null);
  assert.equal(staleAssessment.reason, null);
  assert.equal((await getDifficulty()).question.content_revision, 2);
  assert.equal((await getDifficulty()).assessments[0].content_revision, 1);
  await assert.rejects(() => saveDifficulty(1, 2), /問題の版が変わりました/);
  await saveDifficulty(2, 3);
  await db.exec("reset role");
  await select("update study.questions set body='改稿，確認。', content_revision=1 where id='DMQ-0212'");
  await as(admin);
  assert.equal((await getDifficulty()).question.content_revision, 2);
  assert.deepEqual((await getDifficulty()).assessments.map(({ content_revision, difficulty }) =>
    [content_revision, difficulty]), [[2, 3], [1, 2]]);
  await db.exec("reset role");
  await select("update study.questions set asset_key='revised.png' where id='DMQ-0212'");
  await as(admin);
  assert.equal((await getDifficulty()).question.content_revision, 3);
  await db.exec("reset role");
  await db.exec("set role anon");
  await assert.rejects(() => getDifficulty(), /permission denied/);
  const publicQuestion = (await select("select public.dm_reveal_question('DMQ-0212') as data"))[0].data;
  assert.equal(publicQuestion.content_revision, undefined);
  assert.equal(publicQuestion.assessments, undefined);
  await db.exec("reset role");
  await db.exec("set role anon");
  const catalog = (await select("select public.dm_catalog() as data"))[0].data;
  for (const [prefix, pattern] of [["DM-A-17-", /^DMQ-014[4-8]$/], ["DM-A-28-", /^DMQ-01(?:49|5[0-3])$/]]) {
    const published = catalog.questions.filter(question =>
      pattern.test(question.id) && question.category_id.startsWith(prefix) && question.origin === "ai_original"
    );
    assert.equal(published.length, 5);
  }
  await db.exec("reset role");
  await db.exec(
    `update study.questions set published=(id = 'DMQ-0014');`,
  );
  await db.exec("set role anon");
  assert.equal(
    (await select("select public.dm_catalog() as data"))[0].data.questions
      .length,
    1,
  );
  await db.exec("reset role");
  await as(user1);
  await assert.rejects(() => select("select public.dm_rate_question('DMQ-0037',4)"), /AI作成の公開問題/);
  const start = async () =>
    (
      await select(
        "select public.dm_start_exercise(question_count=>1,replace_existing=>true) as data",
      )
    )[0].data;
  const old = await start(),
    fresh = await start();
  const oldItem = old.items[0],
    freshItem = fresh.items[0];
  const correct = (
    await select("select public.dm_reveal_question($1) as q", [
      freshItem.question.id,
    ])
  )[0].q.correct;
  const a = (
    await select("select public.dm_submit_answer($1,$2) as a", [
      freshItem.id,
      correct,
    ])
  )[0].a;
  assert.equal(a.correct, true);
  assert.equal(freshItem.previous_correct, null);
  assert.deepEqual(freshItem.answer_history, []);
  assert.equal((await start()).items[0].previous_correct, true);
  assert.equal((await select("select public.dm_active_exercise() as data"))[0].data.items[0].previous_correct, true);
  const category = (await select("select public.dm_reveal_question($1) as q", [freshItem.question.id]))[0].q.category_id;
  assert.equal((await select("select public.dm_history_by_category($1::text[]) as h", [[category]]))[0].h.answers.length, 1);
  assert.equal((await select("select public.dm_history_by_category($1::text[]) as h", [["nonexistent"]]))[0].h.answers.length, 0);
  assert.equal((await select("select public.dm_history_by_category($1::text[],1) as h", [[category]]))[0].h.answers.length, 0);

  const retry = (
    await select("select public.dm_submit_answer($1,$2) as a", [
      freshItem.id,
      (correct % 4) + 1,
    ])
  )[0].a;
  assert.equal(retry.selected, correct);
  await as(user2);
  assert.deepEqual((await start()).items[0].answer_history, []);
  assert.equal((await select("select public.dm_history_by_category($1::text[]) as h", [[category]]))[0].h.answers.length, 0);

  await assert.rejects(
    () => select("select public.dm_submit_answer($1,1)", [freshItem.id]),
    /見つかりません/,
  );
  assert.equal(
    (await select("select public.dm_history() as h"))[0].h.answers.length,
    0,
  );
  await assert.rejects(
    () => select("select * from study.answers"),
    /permission denied/,
  );
  await assert.rejects(
    () => select("select public.dm_admin_questions()"),
    /管理者/,
  );
  await as(user1);
  await select("select public.dm_submit_answer($1,$2)", [
    oldItem.id,
    (correct % 4) + 1,
  ]);
  await db.exec("reset role");
  assert.equal(
    (await select("select count(*)::int as n from study.answers"))[0].n,
    2,
  );
  const latest = await select(
    "select sequence from study.latest where user_id=$1 and question_id=$2",
    [user1, freshItem.question.id],
  );
  assert.equal(Number(latest[0].sequence), freshItem.sequence);
  await as(user1);
  const repeatedHistory = (await select("select public.dm_history_by_category($1::text[]) as h", [[category]]))[0].h.answers;
  assert.deepEqual(repeatedHistory.map(({ correct, previous_results }) => [correct, previous_results]), [
    [true, [false]], [false, []],
  ]);
  const nextExercise = await start();
  assert.deepEqual(nextExercise.items[0].answer_history, [true, false]);
  assert.deepEqual((await select("select public.dm_active_exercise() as data"))[0].data.items[0].answer_history, [true, false]);
  await select("select public.dm_rate_question($1,4)", [freshItem.question.id]);
  await select("select public.dm_rate_question($1,5)", [freshItem.question.id]);
  assert.equal((await select("select public.dm_reveal_question($1) as q", [freshItem.question.id]))[0].q.my_rating, 5);
  await as(user2);
  assert.equal((await select("select public.dm_reveal_question($1) as q", [freshItem.question.id]))[0].q.my_rating, null);
  await as(user1);

  await select("select public.dm_reset_history()");
  assert.equal(
    (await select("select public.dm_history() as h"))[0].h.answers.length,
    0,
  );
  await start();
  await select("select public.dm_prepare_account_deletion()");
  await assert.rejects(() => start(), /ログイン/);
  assert.equal(
    (await select("select public.dm_active_exercise() as e"))[0].e,
    null,
  );
  await db.exec("reset role");
  await db.exec(`insert into study.questions(id,title,body,category_id,origin,source,choices,correct,explanation,published)
    select 'all-test-'||n,q.title,q.body,q.category_id,q.origin,q.source,q.choices,q.correct,q.explanation,true
    from study.questions q cross join generate_series(1,101) n where q.id='DMQ-0014'`);
  await as(user2);
  const typeFiltered = (await select(
    "select public.dm_start_exercise('{}',0,false,false,true,array['ai_original']) as data",
  ))[0].data;
  assert.equal(typeFiltered.items.length, 102);
  assert.ok(typeFiltered.items.every(item => item.question.origin === "ai_original"));
  await assert.rejects(
    () => select("select public.dm_start_exercise('{}',0,false,false,true,array['ipa_sample'])"),
    /条件に合う問題/,
  );
  assert.equal((await select("select public.dm_active_exercise() as data"))[0].data.id, typeFiltered.id);
  const all = (await select("select public.dm_start_exercise(question_count=>0,replace_existing=>true) as data"))[0].data;
  assert.equal(all.items.length, 102);
  assert.equal(all.requested, 102);
  assert.equal(new Set(all.items.map(i => i.question.id)).size, 102);
  const limited = (await select("select public.dm_start_exercise(question_count=>10,replace_existing=>true) as data"))[0].data;
  assert.equal(limited.items.length, 10);
  await assert.rejects(() => select("select public.dm_start_exercise(question_count=>0,wrong_only=>true,replace_existing=>true)"), /条件に合う問題/);
  const answeredItems = all.items.slice(0, 100);
  await select(
    "select public.dm_submit_answer((v->>'id')::uuid, case when n <= 5 then 3 else 2 end) from jsonb_array_elements($1::jsonb) with ordinality as row(v,n)",
    [JSON.stringify(answeredItems)],
  );
  const wrongIds = new Set(answeredItems.slice(0, 5).map(i => i.question.id));
  const correctIds = new Set(answeredItems.slice(5).map(i => i.question.id));
  const priorities = ({ items }) => items.map(({ question }) =>
    wrongIds.has(question.id) ? 1 : correctIds.has(question.id) ? 2 : 0,
  );
  const preferred = (await select("select public.dm_start_exercise(question_count=>10,replace_existing=>true) as data"))[0].data;
  assert.deepEqual(priorities(preferred), [0, 0, 1, 1, 1, 1, 1, 2, 2, 2]);
  const preferredAll = (await select("select public.dm_start_exercise(question_count=>0,replace_existing=>true) as data"))[0].data;
  assert.equal(preferredAll.items.length, 102);
  assert.deepEqual(priorities(preferredAll), [0, 0, ...Array(5).fill(1), ...Array(95).fill(2)]);

  await select("select public.dm_submit_answer($1,2)", [preferredAll.items[2].id]);
  wrongIds.delete(preferredAll.items[2].question.id);
  correctIds.add(preferredAll.items[2].question.id);
  const wrongOnly = (await select("select public.dm_start_exercise(question_count=>10,wrong_only=>true,replace_existing=>true) as data"))[0].data;
  assert.deepEqual(priorities(wrongOnly), [1, 1, 1, 1]);

  // 前回正解の問題が回答日時（answered_at）の古い順に出題されること
  const [oldestId, olderId] = [...correctIds];
  await db.exec("reset role");
  await db.query(
    `update study.answers set answered_at = now() - interval '10 days' where user_id = $1 and question_id = $2`,
    [user2, oldestId],
  );
  await db.query(
    `update study.answers set answered_at = now() - interval '5 days' where user_id = $1 and question_id = $2`,
    [user2, olderId],
  );
  await as(user2);
  const oldestFirst = (await select("select public.dm_start_exercise(question_count=>0,replace_existing=>true) as data"))[0].data;
  const correctOrder = oldestFirst.items.slice(6).map((i) => i.question.id);
  assert.equal(correctOrder[0], oldestId);
  assert.equal(correctOrder[1], olderId);

  // 問題別正誤履歴と特定1問チャレンジ
  const qHist = (await select("select public.dm_question_history() as h"))[0].h;
  assert.ok(qHist.length >= 100);
  const single = (await select("select public.dm_start_single_question($1) as data", [oldestId]))[0].data;
  assert.equal(single.items.length, 1);
  assert.equal(single.items[0].question.id, oldestId);

  // 管理者向け単一問題取得RPC (dm_admin_question)
  await db.exec("reset role");
  await db.exec(`
    alter table study.questions
      add column if not exists created_at timestamptz not null default now(),
      add column if not exists updated_at timestamptz not null default now();
  `);
  await db.exec(await readFile("database/question-reviews.sql", "utf8"));
  await db.exec(await readFile("database/admin-single-question.sql", "utf8"));
  await as(user1);
  await assert.rejects(
    () => select("select public.dm_admin_question($1) as data", ["DMQ-0212"]),
    /管理者権限/,
  );
  await as(admin);
  const refreshedAdmin = (await select("select public.dm_admin_question($1) as data", ["DMQ-0212"]))[0].data;
  const listedAdmin = (await adminList()).find(({ id }) => id === "DMQ-0212");
  assert.deepEqual(refreshedAdmin, listedAdmin);
  assert.equal(refreshedAdmin.review.status, "unreviewed");
  await assert.rejects(
    () => select("select public.dm_admin_question($1) as data", ["DMQ-9999"]),
    /問題が見つかりません/,
  );
  await db.close();
});
