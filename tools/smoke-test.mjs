#!/usr/bin/env node
// smoke-test.mjs — ローカルサーブ確認 + アプリのスモークテスト。
// ブラウザ実機の代替として、index.html のインラインスクリプトを Node VM 上で
// 偽DOM・偽IndexedDB・偽YouTube API と一緒に実行し、次を確認する:
//   - HTTP配信で index.html / data.json が相対パス（サブパス配下）で取れる
//   - 起動して今日のキューが実データで描画される
//   - 学習フローが ステップ1→2→3→思い出し→評価 まで進み、進捗が保存される
//   - ラダー計算のサンプル（評価→次回日）が仕様通り
//   - ドリルが1問進み、ラダーが保存される
//   - 同期マージの競合ルール（updatedAt が新しい方）と base64 往復
// YouTube の実際の再生はここでは検証できない（実機確認が必要）。
// 使い方: node tools/smoke-test.mjs （終了コード 0=合格 / 1=不合格）
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const WS = join(ROOT, '..');
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failures++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 1. HTTP配信（サブパス想定） ---------- */
async function httpCheck() {
  const port = 18741;
  const srv = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: WS, stdio: 'ignore' });
  try {
    await sleep(700);
    const base = `http://127.0.0.1:${port}/english-listening-app-build`;
    const r1 = await fetch(`${base}/index.html`);
    const html = await r1.text();
    ok(r1.status === 200 && html.includes('英語リスニング学習'), 'HTTP: サブパス配下で index.html が 200 で取れる');
    const r2 = await fetch(`${base}/data.json`);
    const dj = await r2.json();
    ok(r2.status === 200 && dj.segments.length > 0, 'HTTP: 相対パスで data.json が取れて区間が入っている');
  } finally { srv.kill(); }
}

/* ---------- 2. VMハーネス ---------- */
function buildSandbox(dataJsonText) {
  // 偽 IndexedDB（open/get/put の最小実装）
  const stores = new Map();
  const mkReq = () => ({ result: undefined, onsuccess: null, onerror: null, onupgradeneeded: null });
  const fakeIDB = {
    open() {
      const req = mkReq();
      const db = {
        createObjectStore(n) { if (!stores.has(n)) stores.set(n, new Map()); },
        transaction() {
          return { objectStore() {
            const m = stores.get('kv');
            return {
              get(k) { const r = mkReq(); queueMicrotask(() => { r.result = m.get(k); r.onsuccess && r.onsuccess(); }); return r; },
              put(v, k) { const r = mkReq(); queueMicrotask(() => { m.set(k, structuredClone(v)); r.onsuccess && r.onsuccess(); }); return r; },
            };
          } };
        },
      };
      queueMicrotask(() => { req.result = db; req.onupgradeneeded && req.onupgradeneeded(); req.onsuccess && req.onsuccess(); });
      return req;
    },
  };
  // 偽 YouTube API
  let playerCount = 0;
  class FakePlayer {
    constructor(id, cfg) { playerCount++; this.cfg = cfg; this.loaded = null; queueMicrotask(() => cfg.events.onReady && cfg.events.onReady()); }
    loadVideoById(o) { this.loaded = o; }
    getCurrentTime() { return 0; }
    seekTo() {} playVideo() {} pauseVideo() {} destroy() {} setPlaybackRate() {}
  }
  // 偽 DOM
  const listeners = {};
  const els = new Map();
  const makeEl = id => ({ id, innerHTML: '', hidden: false, dataset: {}, style: {}, value: '', checked: false, classList: { toggle() {}, add() {}, remove() {} }, querySelectorAll: () => [], closest: () => null });
  const documentStub = {
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    getElementById(id) { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); },
    querySelectorAll: () => [],
  };
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    TextEncoder, TextDecoder, btoa, atob, structuredClone,
    indexedDB: fakeIDB,
    navigator: { storage: { persist: async () => true, persisted: async () => true } },
    document: documentStub,
    YT: { Player: FakePlayer },
    fetch: async url => {
      if (String(url).endsWith('data.json')) return { ok: true, status: 200, json: async () => JSON.parse(dataJsonText) };
      throw new Error('unexpected fetch: ' + url);
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  return { sandbox, listeners, els, playerCount: () => playerCount };
}
const fireClick = async (listeners, action, id) => {
  const ev = { target: { closest: sel => sel === '[data-action]' ? { dataset: { action, id } } : null } };
  for (const fn of listeners.click || []) await fn(ev);
  await sleep(30);
};
const fireTab = async (listeners, tab) => {
  const ev = { target: { closest: sel => sel === '#tabs button' ? { dataset: { tab } } : null } };
  for (const fn of listeners.click || []) await fn(ev);
  await sleep(30);
};

async function vmChecks() {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const m = html.match(/\/\*APP-SCRIPT-START\*\/([\s\S]*?)\/\*APP-SCRIPT-END\*\//);
  ok(!!m, 'index.html からアプリスクリプトを抽出できる');
  const dataJsonText = readFileSync(join(ROOT, 'data.json'), 'utf8');
  const vm2 = html.match(/const APP_VERSION = '([^']+)'/);
  const verJson = JSON.parse(readFileSync(join(ROOT, 'version.json'), 'utf8'));
  ok(!!vm2 && verJson.version === vm2[1], '版スタンプ: version.json と index.html の APP_VERSION が一致する');
  ok(html.includes('function findSentencesFor') && html.includes('drillex'), 'ドリル: 答えの前に英語の例文を複数出す仕組みがある');
  ok(html.includes('data-action="check-update"'), '設定: 手動のバージョン確認ボタンがある');
  ok(html.includes('function studyCardHtml') && html.includes('data-action="card-ja"'), 'カード表示モード: 再生連動の文カードと訳トグルがある');
  ok(html.includes("classList.toggle('cardview'") && html.includes('#study-root.cardview .playerwrap'), 'カード専用ビュー: 動画上部固定＋カード領域拡張のレイアウトがある');
  ok(html.includes('function cardSents') && html.includes('字幕と一致しなかった'), 'mdOnly文: 字幕と一致しない対訳メモ文を明示し、カード自動切替から外す');
  ok(html.includes('function scrollCardToCurrent') && html.includes('data-action="card-goto"'), 'カード専用ビュー: 現在の文が先頭に来るよう自動スクロールし、過去の文へも辿れる');
  ok(html.includes('cardLoop') && html.includes('data-action="card-loop"'), 'カード表示: 1文ループモード（自動で進まず、手動の前後移動でループ対象が移る）がある');
  ok(html.includes('function drillExHtml'), 'ドリル: 答えを開いた後も例文が残り、訳が付く');
  ok(html.includes('function wordSpans') && html.includes('translate.google.com'), '単語長押し: Google翻訳を新しいタブで開くルックアップがある');
  ok(html.includes('<meta name="referrer" content="strict-origin-when-cross-origin">') && html.includes('origin: typeof location'), '埋め込みの本人確認: Referrer-Policy を明示し、プレイヤーに origin を渡す（Error 153 対策）');
  ok(html.includes('rel="preconnect"') && html.includes('playerStarted'), 'プレイヤー待ち対策: YouTube系ホストへの preconnect と再生開始検出（読み込み中表示の消去）がある');
  ok(html.includes("host: 'https://www.youtube-nocookie.com'"), 'プレイヤーは youtube-nocookie ホストで作る（standalone 文脈での Cookie 絡みのストール回避を試す試験設定）');
  ok(html.includes('id="study-layer"') && html.includes('function closeStudy'), '学習画面は常設レイヤーにあり、閉じるときはプレイヤーを破棄せず一時停止する');
  ok(html.includes('id="yt-remain"') && html.includes('remainbadge') && html.includes("'あと ' + fmtT"), '区間の残り時間表示（あと m:ss）が動画右下にオーバーレイ表示される');
  ok(html.includes('s.titleJa') && html.includes('この区間:') && html.includes('s.about'), 'リストにタイトル訳・区間の話題・動画の一言解説が出る（メタがある区間のみ）');
  const data = JSON.parse(dataJsonText);
  const { sandbox, listeners, els, playerCount } = buildSandbox(dataJsonText);
  vm.createContext(sandbox);
  vm.runInContext(m[1], sandbox, { filename: 'app-script.js' });
  await sleep(150); // boot() の完了待ち
  const ELA = sandbox.ELA;
  ok(!!ELA && !!ELA.Core, 'スクリプトがエラーなく初期化され Core が公開される');
  const viewHtml = () => els.get('view').innerHTML;

  /* --- キュー描画 --- */
  const today = ELA.Core.todayStr();
  const latestDate = data.segments.map(s => s.date).sort().slice(-1)[0];
  const escT = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  ok(viewHtml().includes('今日のキュー'), '起動後に今日のキューが描画される');
  // 最新配信日の区間のどれかがキューに出る（タイトルはHTMLエスケープして断片照合）
  ok(data.segments.filter(s => s.date === latestDate).some(s => viewHtml().includes(escT(s.title).slice(0, 25))), `キューに最新配信分（${latestDate}）の区間が出る`);
  ok(viewHtml().includes('訂正カウント'), 'キューの見出しに訂正カウント（時間ではない）が出る');

  /* --- タブバー: アイコン＋短ラベル（4タブ） --- */
  const navBlock = (html.split('id="tabs"')[1] || '').split('</nav>')[0];
  ok((navBlock.match(/<svg/g) || []).length >= 4, 'タブバー: 4タブすべてにアイコン（inline SVG）がある');
  ok(['キュー', 'ドリル', '履歴', '設定'].every(l => navBlock.includes(`<span>${l}</span>`)), 'タブバー: 短いラベル（キュー/ドリル/履歴/設定）が付いている');
  ok(!navBlock.includes('履歴・再会待ち'), 'タブバー: 長い旧ラベル（履歴・再会待ち）は使っていない');
  ok(!navBlock.includes('data-tab="pattern"'), 'タブバー: 学習パターンのタブは無い（導線はキュー画面のインフォアイコンへ移動）');

  /* --- ピンチズーム抑止 --- */
  ok(html.includes('maximum-scale=1') && html.includes('user-scalable=no'), 'ピンチズーム抑止: viewport meta に maximum-scale=1 / user-scalable=no がある');
  ok(html.includes("addEventListener('gesturestart'") && html.includes("addEventListener('gesturechange'"), 'ピンチズーム抑止: gesturestart/gesturechange の preventDefault が登録されている');
  ok(html.includes('touch-action:manipulation') || html.includes('touch-action: manipulation'), 'ピンチズーム抑止: touch-action: manipulation が指定されている');

  /* --- 学習パターン: キュー画面のインフォアイコンから開く --- */
  ok(viewHtml().includes('data-action="open-pattern"'), 'パターン導線: キュー画面にインフォアイコンがある');
  await fireClick(listeners, 'open-pattern');
  ok(viewHtml().includes('学習パターン') && viewHtml().includes('時間ではなく訂正の回数を数える'), 'パターン導線: 学習パターン画面が開き、内容が従来通り出る');
  await fireClick(listeners, 'close-pattern');
  ok(viewHtml().includes('今日のキュー'), 'パターン導線: キューへ戻れる');

  /* --- ラダー計算サンプル --- */
  const C = ELA.Core, T = '2026-12-01';
  const eq = (got, exp, msg) => ok(JSON.stringify(got) === JSON.stringify(exp), `ラダー: ${msg} → ${JSON.stringify(got)}`);
  eq(C.applyRating(null, 'got', T), { rung: 2, nextDue: '2026-12-08' }, '新規+拾えた=7日後');
  eq(C.applyRating(null, 'half', T), { rung: 1, nextDue: '2026-12-04' }, '新規+半分=3日後');
  eq(C.applyRating(null, 'lost', T), { rung: 0, nextDue: '2026-12-02' }, '新規+置いていかれた=1日後');
  eq(C.applyRating(3, 'got', T), { rung: 4, nextDue: null }, '14日段+拾えた=卒業');
  eq(C.applyRating(0, 'lost', T), { rung: 0, nextDue: '2026-12-02' }, '1日段+置いていかれた=最低段維持');
  eq(C.applyRating(2, 'half', T), { rung: 2, nextDue: '2026-12-08' }, '7日段+半分=同段維持');
  eq(C.applyDrillResult(null, 'got', T), { rung: 1, nextDue: '2026-12-04' }, 'ドリル新規+分かった=3日後');

  /* --- 学習フロー: ステップを進めて評価まで --- */
  const seg = data.segments.find(s => s.date === '2026-12-01' && s.hasTranscript);
  // フル字幕化で先頭文は訳なし（ja: null）の字幕文になりうる。訳の開示確認は
  // 「訳のある最初の文」を対象にする。
  const jaIdx = seg.sentences.findIndex(x => x.ja);
  const jaSent = seg.sentences[jaIdx];
  await fireClick(listeners, 'open-seg', seg.id);
  await sleep(120);
  const body = () => els.get('study-body').innerHTML;
  ok(body().includes('字幕なしで聞いてください') && !body().includes(jaSent.ja), 'ステップ1: 訳が一切出ていない（先見できない）');
  ok(els.get('study-title').textContent === seg.title && els.has('yt-loading'), '学習画面: 常設レイヤーにタイトルと「読み込み中」表示が入る');
  await fireClick(listeners, 'step-next');
  // 英文中の ' はHTMLエスケープされるため、最初の ' より前の断片で照合する
  ok(body().includes('タップで訳・語注を開く') && body().includes(seg.sentences[0].en.split("'")[0]), 'ステップ2: 英語のみ表示で訳はタップ開示');
  await fireClick(listeners, 'sent-reveal', String(jaIdx));
  ok(body().includes(jaSent.ja.split('。')[0]), 'ステップ2: タップした文の訳が開く');
  await fireClick(listeners, 'step-next');
  ok(body().includes('字幕なしで通して'), 'ステップ3: 聞き直しに進む');
  await fireClick(listeners, 'step-next');
  ok(body().includes('全部閉じた状態で'), '思い出し確認: 最初は塊リストが隠れている');
  await fireClick(listeners, 'recall-open');
  ok(body().includes('落とした塊にチェック'), '思い出し確認: リストを開いて照合できる');
  await fireClick(listeners, 'step-next');
  ok(body().includes('置いていかれた') && body().includes('拾えた'), '評価: 3択が出る');
  await fireClick(listeners, 'rate', 'lost');
  ok(body().includes('意味がわからなかった語') && body().includes('unknown-chip'), '【2】評価の直後に「わからなかった語」のチップ選択ステップが出る');
  const chipText = [...(seg.dailyVocab || []).map(v => v.text), ...seg.sentences.flatMap(s => s.notes.map(n => n.text))].find(t => t && !/[&<>"']/.test(t));
  await fireClick(listeners, 'unknown-chip', chipText);
  await fireClick(listeners, 'unknown-done');
  let st = ELA.App.state;
  ok(st.sessions.length === 1 && st.sessions[0].rating === 'lost', '評価が実施記録として保存される');
  ok(st.sessions[0].unknownWords && st.sessions[0].unknownWords.includes(chipText), '【2】選んだ「わからなかった語」がセッション記録に保存される');
  ok(st.seg[seg.id] && st.seg[seg.id].rung === 0 && st.seg[seg.id].nextDue === C.addDays(today, 1), '新規+置いていかれた → 1日後に再会予定が立つ');
  ok(st.seg[seg.id].unknownWords && st.seg[seg.id].unknownWords.includes(chipText), '【2】区間記録にも最新の「わからなかった語」が残る（次回の事前表示用）');

  /* --- 再会フロー: 改善したら訂正カウントに乗る --- */
  st.seg[seg.id] = { rung: 1, nextDue: today, lastRating: 'lost', lastDate: '2026-11-28', missed: ['__chunk__'], unknownWords: ['__word__'], prevMissed: [], updatedAt: 1 };
  ok(viewHtml().includes('再会'), '期限到来の区間がキューの再会分に出る');
  await fireClick(listeners, 'open-seg', seg.id); await sleep(120);
  ok(body().includes('前回落とした塊') && body().includes('__chunk__') && body().includes('前回わからなかった語') && body().includes('__word__'), '【1】再開時、落とした塊とわからなかった語が分かれて事前表示される');
  await fireClick(listeners, 'pre-play');
  ok(body().includes('字幕なしで聞いてください'), '【1】再生ボタンでステップ1（字幕なしで聞く）へ進む');
  for (let i = 0; i < 4; i++) await fireClick(listeners, 'step-next');
  await fireClick(listeners, 'rate', 'got');
  await fireClick(listeners, 'unknown-done');
  st = ELA.App.state;
  const last = st.sessions[st.sessions.length - 1];
  ok(last.improved === true && last.correctedChunks === 1, '再会で改善+落とした塊を拾えた → 訂正として記録される');
  ok(ELA.Core.correctionsTotal(st) === 2, '訂正カウント = 改善1 + 塊の訂正1 = 2');
  ok(st.seg[seg.id].rung === 2 && st.seg[seg.id].nextDue === C.addDays(today, 7), '再会+拾えた → ラダーが上がり7日後');

  /* --- 過去の配信ビュー: ページングと学習フローへの接続 --- */
  await fireClick(listeners, 'past-open');
  const countRows = () => (viewHtml().match(/data-action="open-seg"/g) || []).length;
  ok(viewHtml().includes('過去の配信') && viewHtml().includes('1 / '), '過去ビュー: 専用ビューが開いてページ位置が出る');
  ok(countRows() === 20, `過去ビュー: 1ページ目の描画は20件に限られる（実際 ${countRows()} 件）`);
  const page1Html = viewHtml();
  await fireClick(listeners, 'past-next');
  ok(viewHtml().includes('2 / ') && countRows() === 20 && viewHtml() !== page1Html, '過去ビュー: 次ページへ進み、描画はページ分のみで内容が変わる');
  await fireClick(listeners, 'past-prev');
  ok(viewHtml().includes('1 / '), '過去ビュー: 前ページへ戻れる');
  const firstPast = [...data.segments].sort((a, b) => b.date.localeCompare(a.date) || a.startSec - b.startSec)[0];
  await fireClick(listeners, 'open-seg', firstPast.id);
  await sleep(120);
  ok(body().includes('字幕なしで聞いてください'), '過去ビュー: 区間を選ぶと通常の学習フロー（ステップ1）に入る');
  ok(playerCount() === 1, 'プレイヤーは最初の1回だけ生成され、区間を開き直しても使い回される');
  await fireClick(listeners, 'study-close');
  ok(viewHtml().includes('過去の配信'), '過去ビュー: 学習を閉じると過去ビューに戻る');
  await fireClick(listeners, 'past-close');
  ok(viewHtml().includes('今日のキュー'), '過去ビュー: 閉じると今日のキューに戻る');

  /* --- ドリル: 1問進む --- */
  await fireTab(listeners, 'drill');
  ok(viewHtml().includes('音なしドリル'), 'ドリル画面が描画される');
  await fireClick(listeners, 'drill-reveal');
  ok(viewHtml().includes('分かった'), 'ドリル: 答えを見ると自己判定が出る');
  await fireClick(listeners, 'drill-judge', 'got');
  const drillEntries = Object.entries(ELA.App.state.drill);
  ok(drillEntries.length === 1 && drillEntries[0][1].nextDue === C.addDays(today, 3), 'ドリル: 判定がラダー（3日後）で保存される');

  /* --- 同期マージ & エンコード --- */
  const a = C.emptyState(); a.seg.x = { rung: 1, updatedAt: 100 };
  const b = C.emptyState(); b.seg.x = { rung: 3, updatedAt: 200 }; b.sessions.push({ id: 's1', at: '2026-12-01T00:00:00Z', date: '2026-12-01', rating: 'got', missed: [], correctedChunks: 0, improved: false });
  const merged = C.mergeStates(a, b);
  ok(merged.seg.x.rung === 3 && merged.sessions.length === 1, '同期マージ: updatedAt が新しいレコードが勝ち、セッションは和集合');
  const rt = ELA.Sync.__test.dec(ELA.Sync.__test.enc({ t: '日本語テスト' }));
  ok(rt.t === '日本語テスト', '同期スナップショットの base64(UTF-8) 往復ができる');
  ok(ELA.Sync.enabled === false, '未ログインでは同期は無効（完全オフライン）');
}

await httpCheck();
await vmChecks();
console.log(failures ? `\n${failures} 件失敗` : '\n全チェック合格');
process.exit(failures ? 1 : 0);
