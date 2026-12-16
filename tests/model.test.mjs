import { test } from "node:test";
import assert from "node:assert/strict";
import {
  shuffled,
  includesCategory,
  relabelExplanation,
  summarizeExerciseResult,
  plainTextExcerpt,
  balancedShuffledQuestions,
  formatDurationJapanese,
} from "../src/model.ts";
test("分類の親子選択とシャッフルの問題重複なし", () => {
  const cs = [
    { id: "a", parent_id: null },
    { id: "b", parent_id: "a" },
  ];
  assert.equal(includesCategory("b", ["a"], cs), true);
  assert.deepEqual([...shuffled([1, 2, 3, 4])].sort(), [1, 2, 3, 4]);
});
test("解説の選択肢参照を表示順へ対応させる", () => {
  assert.equal(
    relabelExplanation(
      "「ア」は正解。選択肢イは不正解。ウィンドウは変更しない。",
      [2, 1, 4, 3],
    ),
    "「イ」は正解。選択肢アは不正解。ウィンドウは変更しない。",
  );
});
test("演習結果集計：全問完了・途中終了・未解答0問・選択肢シャッフル時の分野別集計と誤答一覧", () => {
  const categories = [
    { id: "cat-dm", parent_id: null, name: "データマネジメント", level: 1 },
    { id: "cat-dm-1", parent_id: "cat-dm", name: "品質管理", level: 2 },
    { id: "cat-dm-1-1", parent_id: "cat-dm-1", name: "品質指標", level: 3 },
    { id: "cat-db", parent_id: null, name: "データベース", level: 1 },
    { id: "cat-db-1", parent_id: "cat-db", name: "データモデル", level: 2 },
    { id: "cat-db-1-1", parent_id: "cat-db-1", name: "正規化", level: 3 },
  ];
  const makeQ = (id, categoryId, body) => ({
    id,
    title: id,
    body,
    category_id: categoryId,
    origin: "ai_original",
    source: "",
    choices: [
      { id: 1, body: "**選択肢1**の内容" },
      { id: 2, body: "__選択肢2__の内容" },
      { id: 3, body: "選択肢3の内容" },
      { id: 4, body: "選択肢4の内容" },
    ],
  });

  // 1. 途中終了（3問中2問解答・1問正解1問誤答）
  const partialExercise = {
    id: "ex-1",
    requested: 3,
    available: 3,
    items: [
      {
        id: "item-1",
        sequence: 0,
        question: makeQ("Q1", "cat-db-1-1", "正規化に関する**重要**な設問です。"),
        choice_order: [1, 2, 3, 4],
        answer: { selected: 1, correct: true, correct_choice: 1, explanation: "ok" },
      },
      {
        id: "item-2",
        sequence: 1,
        question: makeQ("Q2", "cat-dm-1-1", "データ品質について__適切でない__ものを選べ。\n改行ありの本文。"),
        choice_order: [3, 1, 4, 2],
        answer: { selected: 1, correct: false, correct_choice: 2, explanation: "ng" },
      },
      {
        id: "item-3",
        sequence: 2,
        question: makeQ("Q3", "cat-db-1-1", "未回答の設問です。"),
        choice_order: [1, 2, 3, 4],
      },
    ],
  };

  const partial = summarizeExerciseResult(partialExercise, categories);
  assert.equal(partial.totalCount, 3);
  assert.equal(partial.answeredCount, 2);
  assert.equal(partial.correctCount, 1);
  assert.equal(partial.accuracyPercent, 50);
  assert.deepEqual(partial.byCategory, [
    { categoryId: "cat-dm", categoryName: "データマネジメント", correct: 0, answered: 1, total: 1 },
    { categoryId: "cat-db", categoryName: "データベース", correct: 1, answered: 1, total: 2 },
  ]);
  assert.equal(partial.wrongItems.length, 1);
  assert.deepEqual(partial.wrongItems[0], {
    itemIndex: 1,
    question: partialExercise.items[1].question,
    categoryName: "データマネジメント",
    bodyExcerpt: "データ品質について適切でないものを選べ。 改行ありの本文。",
    selectedLabel: "イ",
    selectedBody: "選択肢1の内容",
    correctLabel: "エ",
    correctBody: "選択肢2の内容",
  });

  // 2. 全問完了（全問解答）
  const fullExercise = {
    id: "ex-2",
    requested: 2,
    available: 2,
    items: partialExercise.items.slice(0, 2),
  };
  const full = summarizeExerciseResult(fullExercise, categories);
  assert.equal(full.totalCount, 2);
  assert.equal(full.answeredCount, 2);
  assert.equal(full.correctCount, 1);
  assert.equal(full.accuracyPercent, 50);

  // 3. 未解答0問で終了
  const emptyExercise = {
    id: "ex-3",
    requested: 1,
    available: 1,
    items: [partialExercise.items[2]],
  };
  const empty = summarizeExerciseResult(emptyExercise, categories);
  assert.equal(empty.answeredCount, 0);
  assert.equal(empty.accuracyPercent, 0);
  assert.equal(empty.wrongItems.length, 0);

  // 4. 80文字省略
  assert.equal(plainTextExcerpt("あ".repeat(85), 80), "あ".repeat(80) + "…");
});

test("分野バランスランダム出題：8分野から10問抽出時に全8分野が含まれ重複しない", () => {
  const categories = Array.from({ length: 8 }, (_, i) => ({
    id: `cat-${i + 1}`,
    parent_id: null,
    name: `分野${i + 1}`,
    level: 1,
  }));
  const pool = [];
  for (let c = 1; c <= 8; c++) {
    for (let j = 1; j <= 5; j++) {
      pool.push({
        id: `Q-${c}-${j}`,
        title: `Q-${c}-${j}`,
        body: "body",
        category_id: `cat-${c}`,
        origin: "ai_original",
        source: "",
        choices: [
          { id: 1, body: "1" },
          { id: 2, body: "2" },
          { id: 3, body: "3" },
          { id: 4, body: "4" },
        ],
      });
    }
  }

  const picked10 = balancedShuffledQuestions(pool, categories, 10);
  assert.equal(picked10.length, 10);
  assert.equal(new Set(picked10.map((q) => q.id)).size, 10);
  const countsByCat = new Map();
  for (const q of picked10) {
    countsByCat.set(q.category_id, (countsByCat.get(q.category_id) ?? 0) + 1);
  }
  assert.equal(countsByCat.size, 8);
  for (const cnt of countsByCat.values()) {
    assert.ok(cnt >= 1 && cnt <= 2);
  }

  // 1分野のみ選択時
  const singleCatPool = pool.filter((q) => q.category_id === "cat-1");
  const pickedSingle = balancedShuffledQuestions(singleCatPool, categories, 3);
  assert.equal(pickedSingle.length, 3);
  assert.ok(pickedSingle.every((q) => q.category_id === "cat-1"));

  // limit=0（全問）
  const pickedAll = balancedShuffledQuestions(pool, categories, 0);
  assert.equal(pickedAll.length, 40);
  assert.equal(new Set(pickedAll.map((q) => q.id)).size, 40);
});

test("所要時間フォーマット：○分○秒と○時間○○分○○秒の境界値", () => {
  assert.equal(formatDurationJapanese(0), "0分00秒");
  assert.equal(formatDurationJapanese(-5), "0分00秒");
  assert.equal(formatDurationJapanese(59.9), "0分59秒");
  assert.equal(formatDurationJapanese(65), "1分05秒");
  assert.equal(formatDurationJapanese(754), "12分34秒");
  assert.equal(formatDurationJapanese(3600), "1時間00分00秒");
  assert.equal(formatDurationJapanese(3723), "1時間02分03秒");
});
