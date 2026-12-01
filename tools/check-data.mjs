#!/usr/bin/env node
// check-data.mjs — data.json のスキーマと件数を、生成元ファイルと突き合わせて検証する。
// 使い方: node tools/check-data.mjs （終了コード 0=合格 / 1=不合格）
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const WS = join(ROOT, '..');
const BILINGUAL_DIR = join(WS, 'your_files', 'english-bilingual');
const VOCAB_LOG = join(WS, 'goals', 'goal', 'hidden_files', 'vocab-log.md');

let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failures++; };

const data = JSON.parse(readFileSync(join(ROOT, 'data.json'), 'utf8'));
ok(Array.isArray(data.segments) && Array.isArray(data.vocab) && Array.isArray(data.bonuses), 'data.json に segments/vocab/bonuses 配列がある');

// --- スキーマ ---
const segIds = new Set();
let schemaBad = 0;
for (const s of data.segments) {
  if (!s.id || segIds.has(s.id)) schemaBad++;
  segIds.add(s.id);
  if (!/^[A-Za-z0-9_-]{11}$/.test(s.videoId || '')) schemaBad++;
  if (!(s.endSec > s.startSec)) schemaBad++;
  if (typeof s.hasTranscript !== 'boolean' || !Array.isArray(s.sentences)) schemaBad++;
  if (s.hasTranscript && s.sentences.length === 0) schemaBad++;
  for (const x of s.sentences) {
    if (!x.en || !x.ja || typeof x.tSec !== 'number' || !Array.isArray(x.notes)) schemaBad++;
  }
}
ok(schemaBad === 0, `区間スキーマ（id一意・videoId形式・時刻範囲・文の英日完備）違反 ${schemaBad} 件`);
let vocabBad = 0;
for (const v of data.vocab) {
  if (!v.id || !v.text || !v.meaning || !v.date) vocabBad++;
  if (v.sourceType === 'video' && !v.sourceVideoId) vocabBad++;
  if (v.sourceType !== 'video' && v.sourceVideoId) vocabBad++;
}
ok(vocabBad === 0, `単語スキーマ（必須項目・出典種別とvideoIdの整合）違反 ${vocabBad} 件`);

// --- 件数の突き合わせ（生成元を直接数える） ---
const files = readdirSync(BILINGUAL_DIR).filter(f => /^english-bilingual-\d{4}-\d{2}-\d{2}\.md$/.test(f));
let srcSections = 0, srcSentences = 0, srcSectionsWithText = 0;
for (const f of files) {
  const t = readFileSync(join(BILINGUAL_DIR, f), 'utf8');
  srcSections += (t.match(/^##\s/gm) || []).length;
  srcSentences += (t.match(/^\*\*\[\d{1,2}:\d{2}/gm) || []).length;
  for (const part of t.split(/^##\s/m).slice(1)) if (/\*\*\[\d{1,2}:\d{2}/.test(part)) srcSectionsWithText++;
}
const withT = data.segments.filter(s => s.hasTranscript);
const fromBilingual = data.segments.filter(s => s.source === 'bilingual');
ok(fromBilingual.length === srcSections, `対訳md由来の区間数 = セクション数 (${fromBilingual.length} / ${srcSections})`);
ok(withT.length === srcSectionsWithText, `対訳あり区間数 = 文ブロックのあるセクション数 (${withT.length} / ${srcSectionsWithText})（残りは原mdで「字幕取得できず対訳なし」の区間）`);
const nSent = data.segments.reduce((n, s) => n + s.sentences.length, 0);
ok(nSent === srcSentences, `文数 = 対訳mdの文ブロック数 (${nSent} / ${srcSentences})`);

const vocabSrc = readFileSync(VOCAB_LOG, 'utf8');
const srcVocab = (vocabSrc.match(/^-\s*\d{4}-\d{2}-\d{2}\s*\|/gm) || []).length;
ok(data.vocab.length === srcVocab, `単語数 = 単語ログの項目行数 (${data.vocab.length} / ${srcVocab})`);
const withVideo = data.vocab.filter(v => v.sourceVideoId).length;
console.log(`INFO  単語のうち動画出典 ${withVideo} 件（時刻つき ${data.vocab.filter(v => v.sourceSec != null).length} 件）／動画出典なし ${data.vocab.length - withVideo} 件`);
console.log(`INFO  区間 ${data.segments.length} 件（対訳あり ${withT.length}、配信履歴のみ ${data.segments.length - withT.length}）／おまけ ${data.bonuses.length} 件`);

process.exit(failures ? 1 : 0);
