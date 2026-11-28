import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import {
  formatElapsed,
  includesBCategory,
  matchesMatrixFilter,
  matrixColumnValues,
} from "../src/model-b.ts";
import { bCategories, bSampleCases } from "../src/kamoku-b-samples.ts";

test("科目Bカテゴリは4大項目・16小項目で構成されている", () => {
  const majors = bCategories.filter((c) => c.level === 1);
  const minors = bCategories.filter((c) => c.level === 2);
  assert.equal(majors.length, 4);
  assert.equal(minors.length, 16);
  for (const minor of minors) {
    assert.ok(
      majors.some((m) => m.id === minor.parent_id),
      `親カテゴリが存在すること: ${minor.id}`,
    );
  }
});

test("公式サンプル2問＋オリジナル体験1問＋有料8問の整合性（区分・形式・正答・資料アンカー）", () => {
  assert.equal(bSampleCases.length, 11);
  const [q1Case, q2Case, q3Case, q4Case, q5Case, q6Case, q7Case, q8Case, q9Case, q10Case, q11Case] = bSampleCases;

  assert.equal(q1Case.origin, "ipa_sample");
  assert.equal(q1Case.access_tier, "free");
  assert.equal(q1Case.questions[0].choices.length, 9);
  assert.equal(q1Case.questions[0].correct_choice_id, 3); // ウ
  assert.deepEqual(q1Case.questions[0].choices[2].cells, [
    "営業部",
    "マーケティング部",
    "営業部",
    "営業部",
  ]);

  assert.equal(q2Case.origin, "ipa_sample");
  assert.equal(q2Case.access_tier, "free");
  assert.equal(q2Case.questions[0].choices.length, 9);
  assert.equal(q2Case.questions[0].candidates?.length, 6);
  assert.equal(q2Case.questions[0].correct_choice_id, 5); // オ
  assert.deepEqual(q2Case.questions[0].choices[4].cells, ["（二）", "（五）"]);

  assert.equal(q3Case.origin, "ai_original");
  assert.equal(q3Case.access_tier, "free");
  assert.equal(q3Case.source, "オリジナル演習問題（AI作成）");
  assert.equal(q3Case.questions[0].choices.length, 9);
  assert.equal(q3Case.questions[0].candidates?.length, 6);
  assert.equal(q3Case.questions[0].correct_choice_id, 6); // カ
  assert.deepEqual(q3Case.questions[0].choices[5].cells, ["（二）", "（六）"]);

  assert.equal(q4Case.origin, "ai_original");
  assert.equal(q4Case.access_tier, "paid");
  assert.equal(q4Case.source, "オリジナル演習問題（AI作成）");
  assert.equal(q4Case.questions[0].choices.length, 9);
  assert.equal(q4Case.questions[0].candidates?.length, 6);
  assert.equal(q4Case.questions[0].correct_choice_id, 8); // ク
  assert.deepEqual(q4Case.questions[0].choices[7].cells, ["（三）", "（五）"]);

  assert.equal(q5Case.origin, "ai_original");
  assert.equal(q5Case.access_tier, "paid");
  assert.equal(q5Case.source, "オリジナル演習問題（AI作成）");
  assert.equal(q5Case.questions[0].question_type, "single_choice");
  assert.equal(q5Case.questions[0].choices.length, 5);
  assert.equal(q5Case.questions[0].correct_choice_id, 3); // ウ
  assert.ok(q5Case.scenario_blocks.some((b) => b.type === "dialogue"));

  assert.equal(q6Case.origin, "ai_original");
  assert.equal(q6Case.access_tier, "paid");
  assert.equal(q6Case.source, "オリジナル演習問題（AI作成）");
  assert.equal(q6Case.questions[0].question_type, "single_choice");
  assert.equal(q6Case.questions[0].candidates?.length, 4);
  assert.equal(q6Case.questions[0].choices.length, 6);
  assert.equal(q6Case.questions[0].correct_choice_id, 5); // オ (b、d)
  assert.ok(q6Case.scenario_blocks.some((b) => b.type === "dialogue"));

  assert.equal(q7Case.origin, "ai_original");
  assert.equal(q7Case.access_tier, "paid");
  assert.equal(q7Case.difficulty_level, 3);
  assert.equal(q7Case.questions.length, 2);
  assert.equal(q7Case.questions[0].correct_choice_id, 2); // イ ((一), (五))
  assert.equal(q7Case.questions[1].correct_choice_id, 2); // イ (a、c)

  assert.equal(q8Case.origin, "ai_original");
  assert.equal(q8Case.access_tier, "paid");
  assert.equal(q8Case.difficulty_level, 3);
  assert.equal(q8Case.questions[0].choices.length, 9);
  assert.equal(q8Case.questions[0].correct_choice_id, 5); // オ ((二), (五))

  assert.equal(q9Case.origin, "ai_original");
  assert.equal(q9Case.access_tier, "paid");
  assert.equal(q9Case.difficulty_level, 3);
  assert.equal(q9Case.questions[0].question_type, "single_choice");
  assert.equal(q9Case.questions[0].candidates?.length, 4);
  assert.equal(q9Case.questions[0].choices.length, 6);
  assert.equal(q9Case.questions[0].correct_choice_id, 6); // カ (c、d)
  assert.ok(q9Case.scenario_blocks.some((b) => b.type === "dialogue"));

  assert.equal(q10Case.origin, "ai_original");
  assert.equal(q10Case.access_tier, "paid");
  assert.equal(q10Case.difficulty_level, 3);
  assert.equal(q10Case.questions[0].question_type, "matrix_combination");
  assert.equal(q10Case.questions[0].choices.length, 9);
  assert.equal(q10Case.questions[0].correct_choice_id, 4); // エ ((二), (四))

  assert.equal(q11Case.origin, "ai_original");
  assert.equal(q11Case.access_tier, "paid");
  assert.equal(q11Case.difficulty_level, 3);
  assert.equal(q11Case.questions[0].question_type, "single_choice");
  assert.equal(q11Case.questions[0].candidates?.length, 4);
  assert.equal(q11Case.questions[0].choices.length, 6);
  assert.equal(q11Case.questions[0].correct_choice_id, 3); // ウ (a、d)

  // 解説ステップの資料参照アンカーが実在するブロックIDを指していること
  for (const c of bSampleCases) {
    const blockIds = new Set(c.scenario_blocks.map((b) => b.id));
    for (const q of c.questions) {
      for (const step of q.explanation.steps) {
        for (const ref of step.refs) {
          assert.ok(blockIds.has(ref), `${c.id} の参照先 ${ref} が存在すること`);
        }
      }
    }
  }
});

test("includesBCategory は大項目・小項目のどちらの選択にも反応する", () => {
  assert.equal(
    includesBCategory(["DM-B-01-04"], ["DM-B-01"], bCategories),
    true,
  );
  assert.equal(
    includesBCategory(["DM-B-01-04"], ["DM-B-01-04"], bCategories),
    true,
  );
  assert.equal(
    includesBCategory(["DM-B-01-04"], ["DM-B-02"], bCategories),
    false,
  );
});

test("matrixColumnValues と matchesMatrixFilter が正しく絞り込む", () => {
  const q1 = bSampleCases[0].questions[0];
  const cols = matrixColumnValues(q1);
  assert.deepEqual(cols[0], ["営業部", "データ基盤チーム"]);
  assert.deepEqual(cols[1], ["営業部", "マーケティング部", "データ基盤チーム"]);

  const matched = q1.choices.filter((ch) =>
    matchesMatrixFilter(ch, { 0: "営業部", 1: "マーケティング部", 2: "営業部", 3: "営業部" }),
  );
  assert.equal(matched.length, 1);
  assert.equal(matched[0].label, "ウ");
});

test("formatElapsed が MM:SS 形式で整形する", () => {
  assert.equal(formatElapsed(0), "00:00");
  assert.equal(formatElapsed(65), "01:05");
  assert.equal(formatElapsed(300), "05:00");
});

test("科目B DBスキーマとRLS（無料のみ閲覧・有料遮断・管理者/利用権で解放）をPGliteで検証", async () => {
  const db = new PGlite();
  const freeUser = "11111111-1111-4111-8111-111111111111";
  const paidUser = "22222222-2222-4222-8222-222222222222";
  const adminUser = "33333333-3333-4333-8333-333333333333";

  await db.exec(
    `create schema auth;
     create role anon;
     create role authenticated;
     revoke all on schema auth from public;
     grant usage on schema auth to authenticated;
     create table auth.users(id uuid primary key, raw_app_meta_data jsonb default '{}');
     alter table auth.users enable row level security;
     create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
     insert into auth.users(id, raw_app_meta_data) values
       ('${freeUser}', '{}'::jsonb),
       ('${paidUser}', '{}'::jsonb),
       ('${adminUser}', '{"dm_study_admin":true}'::jsonb);`,
  );
  await db.exec(await readFile("database/schema.sql", "utf8"));
  await db.exec(await readFile("database/schema-kamoku-b.sql", "utf8"));
  await db.exec(await readFile("database/schema-kamoku-b-history.sql", "utf8"));
  await db.exec(await readFile("database/seed-kamoku-b.sql", "utf8"));

  // paidUser に有効な有料利用権を付与
  await db.exec(
    `insert into study.entitlements(user_id, product_code, status, provider)
     values ('${paidUser}', 'dm_b_original', 'active', 'manual');`,
  );

  const asRole = async (role, uid = "") => {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid]);
    await db.exec(`set role ${role}`);
  };

  // 1. ゲスト（anon）は無料3問のみ取得でき、有料3問は返らない。正答・解説も伏せられる。
  await asRole("anon", "");
  const anonCatalog = (await db.query("select public.dm_b_catalog() as data")).rows[0].data;
  assert.equal(anonCatalog.categories.length, 20);
  assert.equal(anonCatalog.cases.length, 3);
  assert.equal(anonCatalog.paid_total_count, 8);
  assert.equal(anonCatalog.has_paid_access, false);
  assert.equal(anonCatalog.cases.every((c) => c.access_tier === "free"), true);
  assert.equal("correct_choice_id" in anonCatalog.cases[0].questions[0], false);
  // 無料ケースの正答開示は成功、有料ケースは拒否
  const anonRevealFree = (await db.query("select public.dm_b_reveal_case('DMB-0001') as data")).rows[0].data;
  assert.equal(anonRevealFree.questions[0].correct_choice_id, 3);
  await assert.rejects(
    () => db.query("select public.dm_b_reveal_case('DMB-0004')"),
    /閲覧権限がないか、非公開/,
  );

  // 2. 一般ログインユーザー（未購入）も無料3問のみ、有料は拒否
  await asRole("authenticated", freeUser);
  const freeCatalog = (await db.query("select public.dm_b_catalog() as data")).rows[0].data;
  assert.equal(freeCatalog.cases.length, 3);
  assert.equal(freeCatalog.has_paid_access, false);
  await assert.rejects(
    () => db.query("select public.dm_b_reveal_case('DMB-0006')"),
    /閲覧権限がないか、非公開/,
  );

  // 3. 管理者ユーザーは全11問取得・有料正答開示が可能
  await asRole("authenticated", adminUser);
  const adminCatalog = (await db.query("select public.dm_b_catalog() as data")).rows[0].data;
  assert.equal(adminCatalog.cases.length, 11);
  assert.equal(adminCatalog.has_paid_access, true);
  const adminRevealPaid = (await db.query("select public.dm_b_reveal_case('DMB-0007') as data")).rows[0].data;
  assert.equal(adminRevealPaid.questions.length, 2);
  assert.equal(adminRevealPaid.questions[0].correct_choice_id, 2);
  assert.equal(adminRevealPaid.questions[1].correct_choice_id, 2);

  // 4. 有料利用権（entitlements）を持つ一般ユーザーも全11問取得・有料正答開示が可能
  await asRole("authenticated", paidUser);
  const paidCatalog = (await db.query("select public.dm_b_catalog() as data")).rows[0].data;
  assert.equal(paidCatalog.cases.length, 11);
  assert.equal(paidCatalog.has_paid_access, true);
  const paidRevealPaid = (await db.query("select public.dm_b_reveal_case('DMB-0005') as data")).rows[0].data;
  assert.equal(paidRevealPaid.questions[0].correct_choice_id, 3);

  // 5. 履歴保存は有料問題のみ許可。無料問題（DMB-0001）での開始は拒否。
  await asRole("authenticated", adminUser);
  await assert.rejects(
    () => db.query("select public.dm_b_start_exercise(array['DMB-0001']::text[], true, true, true)"),
    /有料問題のみ/,
  );
  // 一般未購入ユーザーも開始拒否
  await asRole("authenticated", freeUser);
  await assert.rejects(
    () => db.query("select public.dm_b_start_exercise(array['DMB-0007']::text[], true, true, true)"),
    /利用権限が必要/,
  );

  // 6. 管理者で有料2設問ケース（DMB-0007）を開始 → 中断保存 → 再開 → 回答（先見あり・タイマーOFF null含む）→ 完了 → 履歴確認 → リセット
  await asRole("authenticated", adminUser);
  const started = (
    await db.query("select public.dm_b_start_exercise(array['DMB-0007']::text[], true, true, true) as data")
  ).rows[0].data;
  assert.equal(started.items.length, 1);
  const itemId = started.items[0].id;

  // 中断して経過秒数 125秒 を保存 → 再開で取得できること
  await db.query("select public.dm_b_suspend_exercise($1, $2)", [itemId, 125]);
  const active = (await db.query("select public.dm_b_active_exercise() as data")).rows[0].data;
  assert.equal(active.items[0].elapsed_seconds, 125);

  // 設問1を回答（正解=2、所要時間180秒、先見なし）
  const ans1 = (
    await db.query("select public.dm_b_submit_answer($1, 'DMB-0007-Q1', 2, 180, false) as data", [itemId])
  ).rows[0].data;
  assert.equal(ans1.correct, true);
  assert.equal(ans1.elapsed_seconds, 180);
  assert.equal(ans1.used_reveal_before_answer, false);
  // まだ設問2が未回答なので active のまま
  const stillActive = (await db.query("select public.dm_b_active_exercise() as data")).rows[0].data;
  assert.ok(stillActive);

  // 設問2を回答（不正解=1、タイマーOFF想定で elapsed_seconds=null、先見あり=true）
  const ans2 = (
    await db.query("select public.dm_b_submit_answer($1, 'DMB-0007-Q2', 1, null, true) as data", [itemId])
  ).rows[0].data;
  assert.equal(ans2.correct, false);
  assert.equal(ans2.elapsed_seconds, null);
  assert.equal(ans2.used_reveal_before_answer, true);

  // 全設問回答済みなので演習は completed になり active は null
  const completedCheck = (await db.query("select public.dm_b_active_exercise() as data")).rows[0]?.data;
  assert.equal(completedCheck ?? null, null);

  // 最新ステータスと履歴取得を確認
  const status = (await db.query("select public.dm_b_latest_status() as data")).rows[0].data;
  assert.equal(status.has_active_exercise, false);
  assert.equal(status.cases["DMB-0007"].answered_questions, 2);
  assert.equal(status.cases["DMB-0007"].total_questions, 2);
  assert.equal(status.cases["DMB-0007"].all_correct, false);

  const hist = (await db.query("select public.dm_b_history(0) as data")).rows[0].data;
  assert.equal(hist.answers.length, 2);
  assert.equal(hist.answers[0].question_id, "DMB-0007-Q2");
  assert.equal(hist.answers[0].used_reveal_before_answer, true);
  assert.equal(hist.answers[0].elapsed_seconds, null);
  assert.equal(hist.summary.length, 1);
  assert.equal(hist.summary[0].answered, 2);
  assert.equal(hist.summary[0].correct, 1);

  // リセットで科目B履歴も消去されること
  await db.query("select public.dm_reset_history()");
  const histAfterReset = (await db.query("select public.dm_b_history(0) as data")).rows[0].data;
  assert.equal(histAfterReset.answers.length, 0);
});
