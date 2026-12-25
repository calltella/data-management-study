import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeExerciseResult } from "../src/model.ts";
import {
  clearPracticeResult,
  loadPracticeResult,
  PRACTICE_RESULT_STORAGE_KEY,
  savePracticeResult,
} from "../src/client/practice-result-storage.ts";

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, value);
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

const sampleCategories = [
  { id: "DM-A-08", parent_id: null, name: "データマネジメント", level: 1 },
  { id: "DM-A-08-01", parent_id: "DM-A-08", name: "管理目的", level: 2 },
  { id: "DM-A-09", parent_id: null, name: "データ分析・データ利活用", level: 1 },
];

const sampleExercise = {
  id: "ex-1",
  requested: 2,
  available: 2,
  items: [
    {
      id: "item-1",
      sequence: 0,
      choice_order: [1, 2, 3, 4],
      question: {
        id: "DMQ-0001",
        title: "サンプル問題1",
        body: "問題文1",
        category_id: "DM-A-08-01",
        origin: "ai_original",
        source: "デタマネ オリジナル演習問題",
        choices: [
          { id: 1, body: "選択肢1" },
          { id: 2, body: "選択肢2" },
          { id: 3, body: "選択肢3" },
          { id: 4, body: "選択肢4" },
        ],
      },
      answer: {
        selected: 2,
        correct: true,
        correct_choice: 2,
        explanation: "解説1",
      },
    },
    {
      id: "item-2",
      sequence: 1,
      choice_order: [2, 1, 4, 3],
      question: {
        id: "DMQ-0002",
        title: "サンプル問題2",
        body: "問題文2",
        category_id: "DM-A-09",
        origin: "ai_original",
        source: "デタマネ オリジナル演習問題",
        choices: [
          { id: 1, body: "誤答" },
          { id: 2, body: "正答" },
          { id: 3, body: "別選択肢3" },
          { id: 4, body: "別選択肢4" },
        ],
      },
      answer: {
        selected: 1,
        correct: false,
        correct_choice: 2,
        explanation: "解説2",
      },
    },
  ],
};

test("直近の演習結果を保存・復元し、集計結果（正答数・正答率・所要時間・分野別・誤答）が一致する", () => {
  const storage = createMemoryStorage();
  savePracticeResult(sampleExercise, 125, storage);
  const loaded = loadPracticeResult(storage);

  assert.ok(loaded);
  assert.equal(loaded.version, 1);
  assert.equal(loaded.elapsedSeconds, 125);
  assert.deepEqual(
    summarizeExerciseResult(loaded.exercise, sampleCategories),
    summarizeExerciseResult(sampleExercise, sampleCategories),
  );
});

test("clearPracticeResult で前回の結果が確実に破棄される", () => {
  const storage = createMemoryStorage();
  savePracticeResult(sampleExercise, 90, storage);
  assert.ok(loadPracticeResult(storage));

  clearPracticeResult(storage);
  assert.equal(loadPracticeResult(storage), null);
});

test("破損JSONや不正バージョンのデータは null を返しストレージから削除される", () => {
  const storage = createMemoryStorage();

  storage.setItem(PRACTICE_RESULT_STORAGE_KEY, "{broken json");
  assert.equal(loadPracticeResult(storage), null);
  assert.equal(storage.getItem(PRACTICE_RESULT_STORAGE_KEY), null);

  storage.setItem(
    PRACTICE_RESULT_STORAGE_KEY,
    JSON.stringify({ version: 99, exercise: sampleExercise, elapsedSeconds: 10, savedAt: 1 }),
  );
  assert.equal(loadPracticeResult(storage), null);
  assert.equal(storage.getItem(PRACTICE_RESULT_STORAGE_KEY), null);

  storage.setItem(
    PRACTICE_RESULT_STORAGE_KEY,
    JSON.stringify({ version: 1, exercise: { id: "x" }, elapsedSeconds: -5, savedAt: 1 }),
  );
  assert.equal(loadPracticeResult(storage), null);
  assert.equal(storage.getItem(PRACTICE_RESULT_STORAGE_KEY), null);
});

test("ストレージ操作で例外が発生しても安全に処理する", () => {
  const failingStorage = {
    getItem() {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("quota exceeded");
    },
    removeItem() {
      throw new Error("blocked");
    },
  };

  assert.doesNotThrow(() => savePracticeResult(sampleExercise, 30, failingStorage));
  assert.equal(loadPracticeResult(failingStorage), null);
  assert.doesNotThrow(() => clearPracticeResult(failingStorage));
});
