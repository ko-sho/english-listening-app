#!/usr/bin/env node
// check-data.mjs — data.json のスキーマと、翻訳・語注の保存（対訳mdとの突き合わせ）を検証する。
//
// データモデルの前提（2026-12-01〜）:
//   - 英文の網羅は YouTube 字幕（.cache/subtitles/）が担う。fullSubtitles: true の
//     区間は字幕文で全文化され、訳のない文は ja: null / notes: []。
//   - 訳・語注は対訳mdだけが供給する。字幕へマージしても対訳mdの文ブロック数・
//     語注数は 1 件も減っていないことを、生成元を直接数えて突き合わせる。
//   - 字幕キャッシュのない区間は従来通り対訳mdの抜粋のみ（または文なし）。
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
  if (s.hasTranscript !== (s.sentences.length > 0)) schemaBad++;
  if (!(s.captionTrack === null || s.captionTrack === 'manual' || s.captionTrack === 'asr')) schemaBad++;
  if (typeof s.fullSubtitles !== 'boolean') schemaBad++;
  if (s.fullSubtitles && !s.captionTrack) schemaBad++;
  let prev = -Infinity;
  for (const x of s.sentences) {
    if (!x.en || typeof x.en !== 'string') schemaBad++;
    if (!(x.ja === null || (typeof x.ja === 'string' && x.ja.length > 0))) schemaBad++;
    if (typeof x.tSec !== 'number' || !Array.isArray(x.notes)) schemaBad++;
    if (x.ja === null && x.notes.length > 0) schemaBad++; // 訳のない文に語注は付かない
    if (x.tSec < prev) schemaBad++;                        // tSec 昇順
    if (x.tSec < s.startSec - 10 || x.tSec > s.endSec + 10) schemaBad++;
    prev = x.tSec;
  }
}
ok(schemaBad === 0, `区間スキーマ（id一意・videoId形式・時刻範囲・字幕メタ・文の英/訳null可/時刻昇順）違反 ${schemaBad} 件`);
let vocabBad = 0;
for (const v of data.vocab) {
  if (!v.id || !v.text || !v.meaning || !v.date) vocabBad++;
  if (v.sourceType === 'video' && !v.sourceVideoId) vocabBad++;
  if (v.sourceType !== 'video' && v.sourceVideoId) vocabBad++;
}
ok(vocabBad === 0, `単語スキーマ（必須項目・出典種別とvideoIdの整合）違反 ${vocabBad} 件`);

// --- 翻訳・語注の保存（対訳mdを直接数える） ---
const files = readdirSync(BILINGUAL_DIR).filter(f => /^english-bilingual-\d{4}-\d{2}-\d{2}\.md$/.test(f));
let srcSections = 0, srcSentences = 0, srcNotes = 0;
for (const f of files) {
  const t = readFileSync(join(BILINGUAL_DIR, f), 'utf8');
  srcSections += (t.match(/^##\s/gm) || []).length;
  srcSentences += (t.match(/^\*\*\[\d{1,2}:\d{2}/gm) || []).length;
  for (const line of t.split(/\r?\n/)) {
    const m = line.trim().match(/^-\s*(.+?)\s*[:：]\s*(.*)$/);
    if (m && !/^\d{4}-/.test(m[1])) srcNotes++;
  }
}
const fromBilingual = data.segments.filter(s => s.source === 'bilingual');
ok(fromBilingual.length === srcSections, `対訳md由来の区間数 = セクション数 (${fromBilingual.length} / ${srcSections})`);
const jaSents = data.segments.reduce((n, s) => n + s.sentences.filter(x => x.ja).length, 0);
// ja-extra.json（配信履歴のみ由来の区間などの追加訳）も訳の供給元。訳つき文数 = 対訳mdの文ブロック数 + ja-extra適用数。
let jaExtra = {};
try { jaExtra = JSON.parse(readFileSync(join(ROOT, 'tools', 'ja-extra.json'), 'utf8')); } catch { jaExtra = {}; }
const jaExtraTotal = Object.values(jaExtra).reduce((n, a) => n + (Array.isArray(a) ? a.length : 0), 0);
ok(jaSents === srcSentences + jaExtraTotal, `訳つき文数 = 対訳mdの文ブロック数 + ja-extra (${jaSents} / ${srcSentences} + ${jaExtraTotal})（字幕マージで訳が1件も失われていないこと）`);
// ja-extra の各エントリが data.json の文に正しく付いていること
const segById = new Map(data.segments.map(s => [s.id, s]));
let jaExtraBad = 0;
for (const [segId, entries] of Object.entries(jaExtra)) {
  const seg = segById.get(segId);
  if (!seg) { jaExtraBad += entries.length; continue; }
  for (const e of entries) {
    const hit = seg.sentences.find(x => x.tSec === e.tSec && x.ja === e.ja);
    if (!hit) jaExtraBad++;
  }
}
ok(jaExtraBad === 0, `ja-extra の全エントリが data.json の文に付いている（不一致 ${jaExtraBad} 件 / 全 ${jaExtraTotal} 件）`);
// フル字幕区間は全文化訳つき（ja: null の文が残っていないこと）
const fullSegs = data.segments.filter(s => s.fullSubtitles);
const fullUntranslated = fullSegs.filter(s => s.sentences.some(x => x.ja === null));
const fullNullSents = fullSegs.reduce((n, s) => n + s.sentences.filter(x => x.ja === null).length, 0);
ok(fullUntranslated.length === 0, `フル字幕区間は全文化訳つき（訳なし文あり ${fullUntranslated.length} 区間・${fullNullSents} 文）`);
const nNotes = data.segments.reduce((n, s) => n + s.sentences.reduce((a, x) => a + x.notes.length, 0), 0);
ok(nNotes === srcNotes, `語注数 = 対訳mdの語注数 (${nNotes} / ${srcNotes})`);

const vocabSrc = readFileSync(VOCAB_LOG, 'utf8');
const srcVocab = (vocabSrc.match(/^-\s*\d{4}-\d{2}-\d{2}\s*\|/gm) || []).length;
ok(data.vocab.length === srcVocab, `単語数 = 単語ログの項目行数 (${data.vocab.length} / ${srcVocab})`);
const withVideo = data.vocab.filter(v => v.sourceVideoId).length;
console.log(`INFO  単語のうち動画出典 ${withVideo} 件（時刻つき ${data.vocab.filter(v => v.sourceSec != null).length} 件）／動画出典なし ${data.vocab.length - withVideo} 件`);

// --- 字幕カバレッジ（情報表示のみ。端点・間隔の厳密な確認はスポットチェックで行う） ---
const full = data.segments.filter(s => s.fullSubtitles);
let gapOver25 = 0, headOver15 = 0, tailOver30 = 0;
for (const s of full) {
  if (s.sentences[0].tSec - s.startSec > 15) headOver15++;
  if (s.endSec - s.sentences[s.sentences.length - 1].tSec > 30) tailOver30++;
  for (let i = 1; i < s.sentences.length; i++) {
    if (s.sentences[i].tSec - s.sentences[i - 1].tSec > 25) { gapOver25++; break; }
  }
}
const nSent = data.segments.reduce((n, s) => n + s.sentences.length, 0);
console.log(`INFO  区間 ${data.segments.length} 件（文あり ${data.segments.filter(s => s.hasTranscript).length}、フル字幕 ${full.length}＝手動 ${full.filter(s => s.captionTrack === 'manual').length}／自動 ${full.filter(s => s.captionTrack === 'asr').length}）／おまけ ${data.bonuses.length} 件`);
console.log(`INFO  文 ${nSent} 件（うち訳つき ${jaSents} 件）／語注 ${nNotes} 件`);
console.log(`INFO  フル字幕区間のカバレッジ: 先頭が15秒超遅れる ${headOver15} 件、末尾が30秒超手前で終わる ${tailOver30} 件、内部に25秒超の間隔 ${gapOver25} 件（無音・音楽区間の可能性あり）`);

process.exit(failures ? 1 : 0);
