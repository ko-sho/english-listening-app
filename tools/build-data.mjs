#!/usr/bin/env node
// build-data.mjs — 英語リスニング学習アプリ（静的版）の data.json 生成スクリプト
//
// 入力（実データのみ。創作・補完はしない）:
//   1. ~/workspace/your_files/english-bilingual/english-bilingual-YYYY-MM-DD.md
//      … 対訳md（区間・文・訳・語注）。区間の正データはこちらを優先する。
//   2. ~/workspace/goals/goal/hidden_files/delivered-videos.md
//      … 配信履歴。対訳mdのない日（〜2026-11-18）の区間を補う（文はなし＝対訳なし）。
//        おまけ・長尺枠は bonuses（学習対象外リンク）へ。チャット手動追加分は対象外。
//   3. ~/workspace/goals/goal/hidden_files/vocab-log.md
//      … 単語ログ。全行を1件として取り込む。出典が動画IDで始まるものは動画出典、
//        それ以外（本人のチャット質問／他AI一問一答）は動画リンクなし。
//
//   4. .cache/subtitles/<videoId>.json
//      … tools/fetch-subtitles.py が取得した英語字幕（フル）のキャッシュ。
//        ある動画については字幕文で区間を全文化し、対訳md由来の文の訳・語注は
//        時刻近接＋文面類似でマッチした字幕文へ移す。マッチしなかった対訳文は
//        そのまま残す（訳を失わない）。字幕文の訳は作らない（ja: null）。
//        キャッシュはローカルのみで、リポジトリには含めない。
//
// 出力: ../data.json
// 使い方: node tools/build-data.mjs
// 日次更新: 先に python3 tools/fetch-subtitles.py で字幕キャッシュを更新し、
//   対訳mdとvocab-logが増えたら再実行するだけで data.json が再生成される。

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOME_WS = join(HERE, '..', '..'); // ~/workspace
const BILINGUAL_DIR = join(HOME_WS, 'your_files', 'english-bilingual');
const DELIVERED = join(HOME_WS, 'goals', 'goal', 'hidden_files', 'delivered-videos.md');
const VOCAB_LOG = join(HOME_WS, 'goals', 'goal', 'hidden_files', 'vocab-log.md');
const OUT = join(HERE, '..', 'data.json');

// ---------- 時刻ユーティリティ ----------
function parseTime(str) {
  // "0:16" / "56:05" / "1:28:00" -> seconds
  const parts = str.split(':').map(Number);
  if (parts.some(Number.isNaN)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}
function parseDurationJa(str) {
  // "約2分" "約1分48秒" "約1分5秒" "約2時間20分40秒" -> seconds (概算)
  if (!str) return null;
  let total = 0, hit = false;
  const h = str.match(/(\d+)\s*時間/); if (h) { total += +h[1] * 3600; hit = true; }
  const m = str.match(/(\d+)\s*分/); if (m) { total += +m[1] * 60; hit = true; }
  const s = str.match(/(\d+)\s*秒/); if (s) { total += +s[1]; hit = true; }
  return hit ? total : null;
}
const TIME_RE = /\d{1,2}:\d{2}(?::\d{2})?/;

// ---------- 枠（スロット）の正規化 ----------
function slotKey(label) {
  if (/格ゲー/.test(label)) return 'fighting-game';
  if (/バンド|音楽系/.test(label)) return 'music';
  if (/ローテーション枠/.test(label)) return 'rotation';
  if (/日常会話|教材系/.test(label)) return 'daily-conversation';
  if (/メイン/.test(label)) return 'main';
  return 'other';
}

// ---------- 1. 対訳md ----------
function parseBilingualFile(path, date) {
  const text = readFileSync(path, 'utf8');
  const lines = text.split(/\r?\n/);
  const segments = [];
  let cur = null;      // 現在の区間
  let block = null;    // 現在の文ブロック {tSec, lines:[], notes:[]}
  const flushBlock = () => {
    if (cur && block) {
      // 対訳mdの文ブロックは「英語行→日本語行」が空行なしで並ぶ形式。
      // 1行目=英語、以降で日本語を含む最初の行=訳、それ以外の行は英語側へ連結。
      const lines = block.lines;
      const en = lines[0] || '';
      const jaIdx = lines.slice(1).findIndex(p => /[぀-ヿ一-鿿]/.test(p));
      const ja = jaIdx >= 0 ? lines[1 + jaIdx] : '';
      const extraEn = lines.slice(1).filter((_, i) => i !== jaIdx).join(' ');
      cur.sentences.push({ tSec: block.tSec, en: extraEn ? en + ' ' + extraEn : en, ja, notes: block.notes });
    }
    block = null;
  };
  const flushSeg = () => { flushBlock(); if (cur) segments.push(cur); cur = null; };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = line.match(/^##\s+(?:\d+\.\s*)?(.+?)\s*—\s*(.+?)「(.*)」\s*$/);
    if (h) {
      flushSeg();
      cur = {
        id: null, date, slot: slotKey(h[1]), slotLabel: h[1].trim(),
        channel: h[2].trim(), title: h[3].trim(), videoId: null,
        startSec: 0, endSec: 0, chapter: null, hasTranscript: true,
        sentences: [], dailyVocab: [], source: 'bilingual',
      };
      continue;
    }
    if (!cur) continue;
    if (/^#/.test(line) && !/^##/.test(line)) { flushSeg(); continue; }

    const segLine = line.match(/^練習区間：\s*(.+)$/);
    if (segLine) {
      const rest = segLine[1];
      const tm = rest.match(new RegExp(`^(${TIME_RE.source})\\s*〜\\s*(${TIME_RE.source})?`));
      if (tm) {
        cur.startSec = parseTime(tm[1]) ?? 0;
        if (tm[2]) cur.endSec = parseTime(tm[2]) ?? cur.startSec + 120;
        else {
          const dur = parseDurationJa(rest);
          cur.endSec = cur.startSec + (dur ?? 120);
        }
      }
      const ch = rest.match(/「([^」]+)」/);
      if (ch) cur.chapter = ch[1];
      continue;
    }
    const url = line.match(/youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})/);
    if (url) { cur.videoId = url[1]; continue; }

    const ts = line.match(/^\*\*\[(\d{1,2}:\d{2}(?::\d{2})?)\]\*\*/);
    if (ts) {
      flushBlock();
      block = { tSec: parseTime(ts[1]) ?? cur.startSec, lines: [], notes: [] };
      continue;
    }
    if (block) {
      const note = line.match(/^-\s*(.+?)\s*[:：]\s*(.*)$/);
      if (note && !/^\d{4}-/.test(note[1])) {
        let meaning = note[2].trim();
        let dailyVocab = false;
        const dv = meaning.match(/[（(]今日出会う単語[^）)]*[）)]/);
        if (dv) { dailyVocab = true; meaning = meaning.replace(dv[0], '').trim(); }
        const n = { text: note[1].trim(), meaning, dailyVocab };
        block.notes.push(n);
        if (dailyVocab && !cur.dailyVocab.some(v => v.text === n.text)) {
          cur.dailyVocab.push({ text: n.text, meaning: n.meaning });
        }
        continue;
      }
      if (line.trim() && !/^---$/.test(line.trim()) && !/^※/.test(line.trim())) {
        block.lines.push(line.trim());
        continue;
      }
    }
  }
  flushSeg();
  for (const s of segments) {
    s.id = `${s.date}-${s.videoId || 'novid'}-${s.startSec}`;
    // 文ブロックが1つもないセクションは、原mdで「字幕が取得できず対訳なし」の区間
    s.hasTranscript = s.sentences.length > 0;
  }
  return segments.filter(s => s.videoId);
}

// ---------- 2. 配信履歴（対訳のない日の補完＋おまけ） ----------
function parseDelivered(coveredDates) {
  const text = readFileSync(DELIVERED, 'utf8');
  const segments = [], bonuses = [];
  let skippedChat = 0, skippedNoVideo = 0;
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^-\s*(\d{4}-\d{2}-\d{2})（(.+?)）\s*\/\s*(\S+)\s*\/\s*(.+?)\s*\/\s*(.+)$/);
    if (!m) continue;
    const [, date, label, videoId, title, desc] = m;
    if (/おまけ|長尺/.test(label)) {
      if (videoId !== 'なし') bonuses.push({ date, videoId, title, label });
      continue;
    }
    if (/チャット/.test(label)) { skippedChat++; continue; }
    if (videoId === 'なし' || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) { skippedNoVideo++; continue; }
    if (coveredDates.has(date)) continue; // 対訳mdがある日はそちらが正
    const tm = desc.match(new RegExp(`(${TIME_RE.source})\\s*〜`));
    const startSec = tm ? (parseTime(tm[1]) ?? 0) : 0;
    const dur = parseDurationJa(desc) ?? 120;
    const chMatch = desc.replace(new RegExp(`^${TIME_RE.source}\\s*〜\\s*`), '').match(/^([^（※]+)/);
    segments.push({
      id: `${date}-${videoId}-${startSec}`, date,
      slot: slotKey(label), slotLabel: label.replace(/^平日・/, ''),
      channel: null, title, videoId,
      startSec, endSec: startSec + dur, chapter: chMatch ? chMatch[1].trim() || null : null,
      hasTranscript: false, sentences: [], dailyVocab: [], source: 'delivered',
    });
  }
  return { segments, bonuses, skippedChat, skippedNoVideo };
}

// ---------- 3. 単語ログ ----------
function parseVocab() {
  const text = readFileSync(VOCAB_LOG, 'utf8');
  const items = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^-\s*(\d{4}-\d{2}-\d{2})\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*(\d+)\s*$/);
    if (m) {
      const [, date, wordText, meaning, source, count] = m;
      const vid = source.match(/^([A-Za-z0-9_-]{11})（/);
      let sourceSec = null;
      if (vid) {
        const t = source.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*〜/) || source.match(/[、，]\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*[〜～]/);
        if (t) sourceSec = t[3] !== undefined ? (+t[1]) * 3600 + (+t[2]) * 60 + (+t[3]) : (+t[1]) * 60 + (+t[2]);
      }
      items.push({
        id: `v${items.length + 1}`, date, text: wordText, meaning,
        extraNote: '',
        sourceType: vid ? 'video' : (/チャット/.test(source) ? 'chat' : 'other'),
        sourceVideoId: vid ? vid[1] : null,
        sourceSec,
        sourceLabel: source,
        encounterCount: parseInt(count, 10),
      });
      continue;
    }
    // 継続行（ニュアンス追記など）は直前の項目に付ける
    const cont = raw.match(/^\s+-\s*(.+)$/);
    if (cont && items.length) {
      const prev = items[items.length - 1];
      prev.extraNote = prev.extraNote ? prev.extraNote + '\n' + cont[1].trim() : cont[1].trim();
    }
  }
  return items;
}

// ---------- 4. 字幕キャッシュのマージ ----------
const SUB_CACHE_DIR = join(HERE, '..', '.cache', 'subtitles');

function loadCaptions(videoId) {
  const p = join(SUB_CACHE_DIR, `${videoId}.json`);
  if (!existsSync(p)) return null;
  try {
    const c = JSON.parse(readFileSync(p, 'utf8'));
    return c.status === 'ok' && Array.isArray(c.events) && c.events.length ? c : null;
  } catch { return null; }
}

// 字幕イベント列を文単位にまとめる（文末記号／長い間隔／長さ上限で区切る）
function captionSentences(events, startSec, endSec) {
  const evs = events.filter(e => e.t + e.d > startSec - 1 && e.t < endSec + 1);
  const sents = [];
  let cur = null;
  const flush = () => {
    if (cur && cur.text.trim()) {
      sents.push({ tSec: Math.round(cur.t), en: cur.text.trim(), ja: null, notes: [] });
    }
    cur = null;
  };
  for (const e of evs) {
    if (cur && e.t - cur.end > 2.0) flush();
    if (!cur) cur = { t: e.t, text: '', end: e.t };
    cur.text = cur.text ? cur.text + ' ' + e.text : e.text;
    cur.end = e.t + e.d;
    const txt = cur.text.trim();
    if (/[.!?…]["'”’)]?$/.test(txt) || cur.end - cur.t >= 16 || txt.length >= 200) flush();
  }
  flush();
  return sents.filter(s => s.tSec >= startSec - 5 && s.tSec < endSec);
}

function normText(s) {
  return (s || '').toLowerCase().replace(/[^a-z0-9\s']/g, ' ').replace(/\s+/g, ' ').trim();
}
function textSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a.length >= 10 && (a.includes(b) || b.includes(a))) return 1;
  const A = new Set(a.split(' ')), B = new Set(b.split(' '));
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter || 1);
}

// 対訳md由来の文の ja / notes を、時刻近接＋文面類似で字幕文へ移す。
// 移せなかった文は呼び出し側でそのまま残す（訳を失わないため）。
function transferTranslations(capSents, origSents) {
  const used = new Set();
  const unmatched = [];
  for (const o of origSents) {
    const oNorm = normText(o.en);
    let best = -1, bestScore = 0;
    capSents.forEach((c, i) => {
      if (used.has(i)) return;
      if (Math.abs(c.tSec - o.tSec) > 8) return;
      const score = textSimilarity(oNorm, normText(c.en));
      if (score > bestScore) { bestScore = score; best = i; }
    });
    if (best >= 0 && bestScore >= 0.3) {
      capSents[best].ja = o.ja;
      capSents[best].notes = o.notes;
      used.add(best);
    } else {
      unmatched.push(o);
    }
  }
  return unmatched;
}

// 字幕の誤り修正（errata）: tools/caption-fixes.json の {segmentId: [{tSec, en?, drop?, match?, startsWith?}]}
// を文に適用する。再生成しても消えないよう生成側で持つ。tSec は ±2 秒で照合し、match / startsWith で文を特定する。
const FIXES_PATH = join(HERE, 'caption-fixes.json');
let captionFixes = {};
try { captionFixes = JSON.parse(readFileSync(FIXES_PATH, 'utf8')); } catch { captionFixes = {}; }
function applyCaptionFixes(segId, sents) {
  const fixes = captionFixes[segId];
  if (!fixes || !fixes.length) return sents;
  const used = new Set();
  const out = [...sents];
  for (const f of fixes) {
    const idx = out.findIndex((s, i) => {
      if (!s || used.has(i)) return false;
      if (Math.abs(s.tSec - f.tSec) > 2) return false;
      if (f.match && !s.en.includes(f.match)) return false;
      if (f.startsWith && !s.en.startsWith(f.startsWith)) return false;
      return true;
    });
    if (idx < 0) continue;
    used.add(idx);
    if (f.drop) {
      const dropped = out[idx];
      out[idx] = null;
      // 落とした文が訳・語注を持っていたら、訳のない隣の文へ移して訳を失わないようにする
      if (dropped.ja || (dropped.notes && dropped.notes.length)) {
        const near = [...out.slice(0, idx)].reverse().find(s => s && !s.ja) || out.slice(idx + 1).find(s => s && !s.ja);
        if (near) {
          if (!near.ja && dropped.ja) near.ja = dropped.ja;
          if (dropped.notes && dropped.notes.length) near.notes = (near.notes || []).concat(dropped.notes);
        }
      }
    }
    else if (f.en) out[idx] = { ...out[idx], en: f.en, fixed: true };
  }
  return out.filter(Boolean);
}

// 自動字幕の「怪しい文」フラグ（試験範囲は SUSPECT_VIDEO_IDS の動画だけ。2026-12-01 は HardLore で試行）。
// gap = 伏せ字・欠落（[ __ ]）、dup = 直前の文とほぼ同じ（ASR の二重出力っぽい）。
const SUSPECT_VIDEO_IDS = new Set(['ilz9He2bgSE']);
function flagSuspects(seg) {
  if (!SUSPECT_VIDEO_IDS.has(seg.videoId)) return;
  let prev = null;
  for (const s of seg.sentences) {
    const reasons = [];
    if (/\[\s*__\s*\]/.test(s.en)) reasons.push('gap');
    if (prev) {
      const a = normText(prev.en), b = normText(s.en);
      if (a && b && (textSimilarity(a, b) >= 0.55 || (a.length >= 25 && b.includes(a)) || (b.length >= 25 && a.includes(b)))) reasons.push('dup');
    }
    if (reasons.length) s.suspect = reasons;
    prev = s;
  }
}

// 配信履歴のみ由来の区間などの追加訳: tools/ja-extra.json の {segmentId: [{tSec, en?, ja}]}
// を、字幕マージ後の文に tSec（同秒の文が複数ある場合は en も）で照合して適用する。
// 対訳mdに由来しない区間の訳はここが供給元。build-data の再実行で消えない。
// 既に訳のある文は上書きしない（対訳md由来の訳を壊さない）。
const JA_EXTRA_PATH = join(HERE, 'ja-extra.json');
let jaExtra = {};
try { jaExtra = JSON.parse(readFileSync(JA_EXTRA_PATH, 'utf8')); } catch { jaExtra = {}; }
let jaExtraApplied = 0, jaExtraMissed = 0;
function applyJaExtra(segments) {
  for (const s of segments) {
    const entries = jaExtra[s.id];
    if (!entries || !entries.length) continue;
    for (const e of entries) {
      if (!e.ja) { jaExtraMissed++; continue; }
      const cands = s.sentences.filter(x => x.tSec === e.tSec && x.ja === null);
      let target = null;
      if (cands.length === 1) target = cands[0];
      else if (cands.length > 1 && e.en) target = cands.find(x => x.en === e.en) || null;
      else if (cands.length === 0 && e.en) {
        // tSec がずれている場合の救済: 同文面の訳なし文が1件だけならそれに付ける
        const byEn = s.sentences.filter(x => x.en === e.en && x.ja === null);
        if (byEn.length === 1) target = byEn[0];
      }
      if (target) { target.ja = e.ja; jaExtraApplied++; }
      else jaExtraMissed++;
    }
  }
}

function mergeCaptionsInto(seg) {
  seg.captionTrack = null;
  seg.fullSubtitles = false;
  const cap = loadCaptions(seg.videoId);
  if (!cap) return;
  const capSents = captionSentences(cap.events, seg.startSec, seg.endSec);
  if (!capSents.length) return;
  const unmatched = transferTranslations(capSents, seg.sentences);
  // 字幕のどの文にも一致しなかった対訳mdの文は、実在が確認できないため mdOnly を付けて残す
  // （アプリでは「字幕に一致なし」と表示し、カード表示の自動切替からは外す。2026-12-01 に実例を確認）
  for (const u of unmatched) u.mdOnly = true;
  seg.sentences = capSents.concat(unmatched).sort((a, b) => a.tSec - b.tSec);
  seg.sentences = applyCaptionFixes(seg.id, seg.sentences);
  flagSuspects(seg);
  seg.captionTrack = cap.track && cap.track.kind ? cap.track.kind : null;
  seg.fullSubtitles = true;
  seg.hasTranscript = seg.sentences.length > 0;
}

// ---------- 実行 ----------
const files = readdirSync(BILINGUAL_DIR).filter(f => /^english-bilingual-\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort();
let segments = [];
const coveredDates = new Set();
for (const f of files) {
  const date = f.match(/(\d{4}-\d{2}-\d{2})/)[1];
  const segs = parseBilingualFile(join(BILINGUAL_DIR, f), date);
  if (segs.length) coveredDates.add(date);
  segments = segments.concat(segs);
}
const del = parseDelivered(coveredDates);
segments = segments.concat(del.segments);
segments.sort((a, b) => a.date.localeCompare(b.date) || a.startSec - b.startSec);
for (const s of segments) mergeCaptionsInto(s);
applyJaExtra(segments);

// 動画・区間のメタ情報（タイトル日本語訳・動画の一言解説・区間の話題）: tools/meta-extra.json の
// { videos: {videoId: {titleJa, about}}, segments: {segmentId: {topic}} } を最終区間に適用する。
// 生成は配信時（およびバックフィル時）に人が読み手として書き、ここは供給元としてマージするだけ。
// build-data の再実行で消えない。メタのない区間はフィールド自体を持たず、アプリ側は表示を省略する。
const META_EXTRA_PATH = join(HERE, 'meta-extra.json');
let metaExtra = { videos: {}, segments: {} };
try { const m = JSON.parse(readFileSync(META_EXTRA_PATH, 'utf8')); metaExtra = { videos: m.videos || {}, segments: m.segments || {} }; } catch (e) { if (e.code !== 'ENOENT') console.warn('meta-extra.json の読み込みに失敗（メタ情報なしで続行）:', e.message); }
function applyMetaExtra(segments) {
  for (const s of segments) {
    const v = metaExtra.videos[s.videoId];
    if (v) { if (v.titleJa) s.titleJa = v.titleJa; if (v.about) s.about = v.about; }
    const t = metaExtra.segments[s.id];
    if (t && t.topic) s.topic = t.topic;
  }
}
applyMetaExtra(segments);
const vocab = parseVocab();

const out = {
  generatedAt: new Date().toISOString(),
  generator: 'tools/build-data.mjs',
  notes: [
    '字幕キャッシュのある区間は YouTube 英語字幕で全文を収録（fullSubtitles: true）。訳は対訳md由来の文と tools/ja-extra.json 由来の文に付き、全文化訳つき。',
    '字幕のない区間は従来通り対訳mdの抜粋のみ。文の時刻は字幕イベント先頭（概略）。',
    '対訳mdのない日の区間は配信履歴から補完。字幕もない場合は文は空（対訳なし）。時刻・長さは概算。',
  ],
  segments,
  bonuses: del.bonuses,
  vocab,
};
writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');

const nSent = segments.reduce((n, s) => n + s.sentences.length, 0);
const nNotes = segments.reduce((n, s) => n + s.sentences.reduce((a, x) => a + x.notes.length, 0), 0);
const nJa = segments.reduce((n, s) => n + s.sentences.filter(x => x.ja).length, 0);
console.log(JSON.stringify({
  bilingualFiles: files.length,
  segments: segments.length,
  segmentsWithTranscript: segments.filter(s => s.hasTranscript).length,
  segmentsFromDeliveredOnly: segments.filter(s => s.source === 'delivered').length,
  segmentsWithFullSubtitles: segments.filter(s => s.fullSubtitles).length,
  captionTracks: {
    manual: segments.filter(s => s.captionTrack === 'manual').length,
    asr: segments.filter(s => s.captionTrack === 'asr').length,
    none: segments.filter(s => !s.captionTrack).length,
  },
  sentences: nSent, sentencesWithJa: nJa, notes: nNotes,
  jaExtraEntries: Object.values(jaExtra).reduce((n, a) => n + a.length, 0),
  jaExtraApplied, jaExtraMissed,
  bonuses: del.bonuses.length,
  vocab: vocab.length,
  vocabWithVideo: vocab.filter(v => v.sourceVideoId).length,
  vocabWithSec: vocab.filter(v => v.sourceSec != null).length,
  skippedChatEntries: del.skippedChat, skippedNoVideo: del.skippedNoVideo,
  dates: [...new Set(segments.map(s => s.date))],
}, null, 2));
