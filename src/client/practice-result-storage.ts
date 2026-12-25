import type { Exercise } from "../model.ts";

export const PRACTICE_RESULT_STORAGE_KEY = "dm_last_practice_result_v1";

export interface PracticeResultSnapshot {
  version: 1;
  exercise: Exercise;
  elapsedSeconds: number | null;
  savedAt: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultSessionStorage(): StorageLike | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isValidSnapshot(value: unknown): value is PracticeResultSnapshot {
  if (!isRecord(value)) return false;
  if (value.version !== 1) return false;
  if (typeof value.savedAt !== "number" || !Number.isFinite(value.savedAt)) {
    return false;
  }
  const elapsed = value.elapsedSeconds;
  if (
    elapsed !== null &&
    (typeof elapsed !== "number" || !Number.isFinite(elapsed) || elapsed < 0)
  ) {
    return false;
  }
  const ex = value.exercise;
  if (!isRecord(ex)) return false;
  if (typeof ex.id !== "string" || !Array.isArray(ex.items)) return false;
  return true;
}

export function savePracticeResult(
  exercise: Exercise,
  elapsedSeconds: number | null,
  storage: StorageLike | null = defaultSessionStorage(),
): void {
  if (!storage) return;
  const snapshot: PracticeResultSnapshot = {
    version: 1,
    exercise,
    elapsedSeconds,
    savedAt: Date.now(),
  };
  try {
    storage.setItem(PRACTICE_RESULT_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // ストレージ容量超過や無効環境では保存をスキップする
  }
}

export function loadPracticeResult(
  storage: StorageLike | null = defaultSessionStorage(),
): PracticeResultSnapshot | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(PRACTICE_RESULT_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isValidSnapshot(parsed)) {
      try {
        storage.removeItem(PRACTICE_RESULT_STORAGE_KEY);
      } catch {
        // 削除失敗時は無視
      }
      return null;
    }
    return parsed;
  } catch {
    try {
      storage.removeItem(PRACTICE_RESULT_STORAGE_KEY);
    } catch {
      // 削除失敗時は無視
    }
    return null;
  }
}

export function clearPracticeResult(
  storage: StorageLike | null = defaultSessionStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(PRACTICE_RESULT_STORAGE_KEY);
  } catch {
    // 無効環境では無視
  }
}
