import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import worker from "../src/index.ts";

const userActive = "11111111-1111-4111-8111-111111111111";
const userBlocked = "22222222-2222-4222-8222-222222222222";

test("glossary-terms.json の整合性・禁止記法チェック", async () => {
  const raw = await readFile("database/glossary-terms.json", "utf8");
  const terms = JSON.parse(raw);
  assert.ok(Array.isArray(terms) && terms.length >= 90);

  const ids = new Set();
  for (const t of terms) {
    assert.ok(t.id && !ids.has(t.id), `duplicate or empty id: ${t.id}`);
    ids.add(t.id);
    assert.match(t.category_id, /^DM-A-(08|09|10|17|24|27|28|29)$/);
    assert.ok(t.term && t.short_definition);
    if (t.diagram_key !== null) {
      assert.match(
        t.diagram_key,
        /^explanation-diagrams\/[a-zA-Z0-9_.-]+\.(?:png|jpe?g|webp)$/,
      );
    }
    const text = [t.term, t.reading, t.english, t.short_definition, t.detail_markdown].join("\n");
    assert.equal(text.includes("<"), false, `HTML '<' in ${t.id}`);
    assert.equal(text.includes("$"), false, `TeX '$' in ${t.id}`);
    assert.equal(text.includes("\\n"), false, `literal \\n in ${t.id}`);
  }

  for (const t of terms) {
    for (const rid of t.related_term_ids) {
      assert.ok(ids.has(rid), `broken related_term_id ${rid} in ${t.id}`);
    }
  }
});

test("dm_glossary() は未ログイン・停止アカウントを拒否し、有効会員へ公開用語を返す", async () => {
  const db = new PGlite();
  await db.exec(
    `create schema auth;
     create role anon;
     create role authenticated;
     revoke all on schema auth from public;
     grant usage on schema auth to authenticated;
     create table auth.users(id uuid primary key, raw_app_meta_data jsonb default '{}');
     alter table auth.users enable row level security;
     create function auth.uid() returns uuid language sql stable as $$
       select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
     $$;
     insert into auth.users(id) values ('${userActive}'), ('${userBlocked}');`,
  );
  await db.exec(await readFile("database/schema.sql", "utf8"));
  await db.exec(await readFile("database/seed.sql", "utf8"));
  await db.exec(await readFile("database/glossary.sql", "utf8"));
  await db.exec(await readFile("database/glossary-seed.sql", "utf8"));

  await db.exec(
    `insert into study.accounts(user_id, blocked) values ('${userBlocked}', true);
     insert into study.glossary_terms(id, term, category_id, short_definition, published)
     values ('hidden-draft-term', '非公開テスト用語', 'DM-A-08', '公開されない下書き用語。', false);`,
  );

  // anon は実行不可
  await db.exec(`set role anon;`);
  await assert.rejects(
    () => db.query("select public.dm_glossary()"),
    /permission denied/i,
  );
  await db.exec(`reset role;`);

  // 停止アカウントはエラー
  await db.exec(`set role authenticated;`);
  await db.query(`select set_config('request.jwt.claim.sub', '${userBlocked}', false)`);
  await assert.rejects(
    () => db.query("select public.dm_glossary()"),
    /ログインが必要です/,
  );

  // 有効会員は8大分類・公開用語のみ取得可能
  await db.query(`select set_config('request.jwt.claim.sub', '${userActive}', false)`);
  const res = await db.query("select public.dm_glossary() as data");
  const payload = res.rows[0].data;
  assert.equal(payload.categories.length, 8);
  assert.ok(payload.terms.length >= 90);
  assert.equal(
    payload.terms.some((t) => t.id === "hidden-draft-term"),
    false,
  );
  await db.exec(`reset role;`);
  await db.close();
});

test("GET /api/glossary/pdf は未認証リクエストを 401 で拒否する", async () => {
  const req = new Request("https://example.com/api/glossary/pdf", {
    method: "GET",
  });
  const env = {
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "test-key",
    QUESTION_IMAGES: {
      get: async () => {
        throw new Error("should not read R2 when unauthenticated");
      },
    },
  };
  const res = await worker.fetch(req, env);
  assert.equal(res.status, 401);
});

test("用語集のタイトルは『データマネジメント 用語集』で初期表示時は一覧が空になる", async () => {
  const src = await readFile("src/client/glossary.ts", "utf8");
  assert.ok(!src.includes("<h1>デタマネ 用語集</h1>"));
  assert.equal(
    (src.match(/<h1>データマネジメント 用語集<\/h1>/g) ?? []).length,
    4,
  );
  assert.match(src, /let selectedCategory:\s*string \| null = null;/);
  assert.match(src, /function hasActiveCriteria\(\):\s*boolean/);
  assert.match(src, /if \(!hasActiveCriteria\(\)\) return \[\];/);
  assert.match(src, /bindExplanationImageZoom\(root\)/);
  assert.match(src, /<details class="glossary-card"/);
  assert.match(src, /<summary class="glossary-card-summary">/);
  assert.match(src, /target\.open = true;/);
  assert.ok(!src.includes("glossary-pdf-banner"));
  assert.match(src, /export async function downloadGlossaryPdf/);
  assert.match(src, /export function renderGlossaryDownload/);
  assert.ok(src.includes("#login?mode=register"));
  assert.ok(src.includes("用語集PDFをダウンロード"));
  assert.ok(src.includes("無料会員登録するとできること"));

  const mainTs = await readFile("src/client/main.ts", "utf8");
  assert.ok(!mainTs.includes('data-action="download-glossary-pdf"'));
  assert.ok(mainTs.includes('href="#glossary">用語集</a>'));
  assert.ok(
    mainTs.includes(
      'href="#glossary-download">（ダウンロード ※無料会員）</a>',
    ),
  );
  assert.ok(mainTs.includes('data-action="sidebar-glossary-download"'));
  assert.ok(mainTs.includes("downloadGlossaryPdf("));
  assert.ok(mainTs.includes('path === "glossary-download"'));
  assert.ok(mainTs.includes("renderGlossaryDownload"));
  assert.ok(mainTs.includes('modeParam === "register"'));

  const css = await readFile("src/client/style.css", "utf8");
  assert.match(
    css,
    /\.glossary-cat-chip:hover,[\s\S]*?color:\s*#ffffff;/,
  );
});
