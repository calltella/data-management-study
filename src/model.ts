export interface Category {
  id: string;
  parent_id: string | null;
  name: string;
  level: number;
}
export interface Choice {
  id: number;
  body: string;
  explanation?: string;
  diagram_key?: string;
}
export interface Question {
  id: string;
  public_id?: string;
  title: string;
  body: string;
  category_id: string;
  origin: string;
  source: string;
  choices: Choice[];
  asset_key?: string | null;
  my_rating?: number | null;
  rating_count?: number;
  rating_average?: number | null;
  published?: boolean;
  correct?: number;
  explanation?: string;
  diagram_key?: string;
  difficulty_level?: 1 | 2 | 3 | null;
  difficulty_reason?: string | null;
}
export interface ExerciseItem {
  id: string;
  sequence: number;
  question: Question;
  choice_order: number[];
  previous_correct?: boolean | null;
  answer_history?: boolean[];
  answer?: {
    selected: number;
    correct: boolean;
    explanation: string;
    correct_choice: number;
  } | null;
}
export interface Exercise {
  id: string;
  items: ExerciseItem[];
  requested: number;
  available: number;
  localOnly?: boolean;
}
export interface CategoryResultSummary {
  categoryId: string;
  categoryName: string;
  correct: number;
  answered: number;
  total: number;
}
export interface WrongQuestionSummary {
  itemIndex: number;
  question: Question;
  categoryName: string;
  bodyExcerpt: string;
  selectedLabel: string;
  selectedBody: string;
  correctLabel: string;
  correctBody: string;
}
export interface ExerciseResultSummary {
  totalCount: number;
  answeredCount: number;
  correctCount: number;
  accuracyPercent: number;
  byCategory: CategoryResultSummary[];
  wrongItems: WrongQuestionSummary[];
}
export function shuffled<T>(values: readonly T[], random = Math.random): T[] {
  const a = [...values];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}
export function includesCategory(
  id: string,
  selected: string[],
  categories: Category[],
): boolean {
  if (!selected.length) return true;
  const seen = new Set<string>();
  let current: string | null = id;
  while (current && !seen.has(current)) {
    if (selected.includes(current)) return true;
    seen.add(current);
    current = categories.find((c) => c.id === current)?.parent_id ?? null;
  }
  return false;
}

export function orderedCategories(values: Category[]): Category[] {
  const out: Category[] = [];
  const seen = new Set<string>();
  function visit(parent: string | null) {
    for (const c of values.filter((c) => c.parent_id === parent)) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      out.push(c);
      visit(c.id);
    }
  }
  visit(null);
  return out;
}
export function relabelExplanation(text: string, order: number[]): string {
  return text.replace(
    /([「『（(])([アイウエ])([」』）)])|選択肢([アイウエ])/g,
    (_, open, label, close, bare) => {
      const original = "アイウエ".indexOf(label ?? bare) + 1;
      const display = "アイウエ"[order.indexOf(original)] ?? label ?? bare;
      return bare ? "選択肢" + display : open + display + close;
    },
  );
}

const CHOICE_LABELS = ["ア", "イ", "ウ", "エ"] as const;

function stripInlineMarkup(text: string): string {
  return text
    .replace(/\u0332/g, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function plainTextExcerpt(text: string, maxLength = 80): string {
  const cleaned = stripInlineMarkup(text);
  const chars = Array.from(cleaned);
  return chars.length > maxLength
    ? chars.slice(0, maxLength).join("") + "…"
    : cleaned;
}

export function topLevelCategory(
  categoryId: string,
  categories: readonly Category[],
): { id: string; name: string } {
  const seen = new Set<string>();
  let current = categories.find((c) => c.id === categoryId);
  let last = current;
  while (current && !seen.has(current.id)) {
    if (current.level === 1 || !current.parent_id) {
      return { id: current.id, name: current.name };
    }
    seen.add(current.id);
    last = current;
    const parentId = current.parent_id;
    current = categories.find((c) => c.id === parentId);
  }
  return last
    ? { id: last.id, name: last.name }
    : { id: "__uncategorized__", name: "未分類" };
}

export function summarizeExerciseResult(
  exercise: Exercise,
  categories: readonly Category[],
): ExerciseResultSummary {
  const totalCount = exercise.items.length;
  let answeredCount = 0;
  let correctCount = 0;
  const categoryMap = new Map<string, CategoryResultSummary>();
  const wrongItems: WrongQuestionSummary[] = [];

  for (let i = 0; i < exercise.items.length; i++) {
    const item = exercise.items[i]!;
    const top = topLevelCategory(item.question.category_id, categories);
    let bucket = categoryMap.get(top.id);
    if (!bucket) {
      bucket = {
        categoryId: top.id,
        categoryName: top.name,
        correct: 0,
        answered: 0,
        total: 0,
      };
      categoryMap.set(top.id, bucket);
    }
    bucket.total += 1;

    const answer = item.answer;
    if (!answer) continue;

    answeredCount += 1;
    bucket.answered += 1;
    if (answer.correct) {
      correctCount += 1;
      bucket.correct += 1;
    } else {
      const order = item.choice_order;
      const selectedPos = order.indexOf(answer.selected);
      const correctPos = order.indexOf(answer.correct_choice);
      const selectedChoice = item.question.choices.find(
        (c) => c.id === answer.selected,
      );
      const correctChoice = item.question.choices.find(
        (c) => c.id === answer.correct_choice,
      );
      wrongItems.push({
        itemIndex: i,
        question: item.question,
        categoryName: top.name,
        bodyExcerpt: plainTextExcerpt(item.question.body, 80),
        selectedLabel: CHOICE_LABELS[selectedPos] ?? "",
        selectedBody: stripInlineMarkup(selectedChoice?.body ?? ""),
        correctLabel: CHOICE_LABELS[correctPos] ?? "",
        correctBody: stripInlineMarkup(correctChoice?.body ?? ""),
      });
    }
  }

  const orderIndex = new Map<string, number>();
  categories.forEach((c, idx) => orderIndex.set(c.id, idx));
  const byCategory = Array.from(categoryMap.values()).sort((a, b) => {
    const ai = orderIndex.get(a.categoryId) ?? Number.MAX_SAFE_INTEGER;
    const bi = orderIndex.get(b.categoryId) ?? Number.MAX_SAFE_INTEGER;
    return ai - bi;
  });

  const accuracyPercent =
    answeredCount > 0 ? Math.round((correctCount / answeredCount) * 100) : 0;

  return {
    totalCount,
    answeredCount,
    correctCount,
    accuracyPercent,
    byCategory,
    wrongItems,
  };
}

export function balancedShuffledQuestions(
  pool: readonly Question[],
  categories: readonly Category[],
  limit: number,
  random = Math.random,
): Question[] {
  if (!pool.length) return [];
  const buckets = new Map<string, Question[]>();
  for (const q of pool) {
    const key = topLevelCategory(q.category_id, categories).id;
    const list = buckets.get(key);
    if (list) list.push(q);
    else buckets.set(key, [q]);
  }
  const shuffledBuckets = shuffled(
    Array.from(buckets.values()).map((items) => shuffled(items, random)),
    random,
  );
  const targetCount = limit > 0 ? Math.min(limit, pool.length) : pool.length;
  const picked: Question[] = [];
  let cursor = 0;
  while (picked.length < targetCount) {
    let addedInRound = false;
    for (const bucket of shuffledBuckets) {
      if (cursor < bucket.length) {
        picked.push(bucket[cursor]!);
        addedInRound = true;
        if (picked.length >= targetCount) break;
      }
    }
    if (!addedInRound) break;
    cursor += 1;
  }
  return shuffled(picked, random);
}

/**
 * 秒数を「○分○秒」（1時間以上は「○時間○分○秒」）形式へ整形する。
 */
export function formatDurationJapanese(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${hours}時間${String(minutes).padStart(2, "0")}分${String(secs).padStart(2, "0")}秒`;
  }
  return `${minutes}分${String(secs).padStart(2, "0")}秒`;
}

export interface GlossaryCategory {
  id: string;
  name: string;
}

export interface GlossaryTerm {
  id: string;
  term: string;
  reading: string;
  english: string;
  category_id: string;
  importance: "core" | "related";
  short_definition: string;
  detail_markdown: string;
  diagram_key: string | null;
  related_term_ids: string[];
  sort_order: number;
}

export interface GlossaryResponse {
  categories: GlossaryCategory[];
  terms: GlossaryTerm[];
}
