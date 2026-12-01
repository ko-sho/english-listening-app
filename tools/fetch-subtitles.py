#!/usr/bin/env python3
# fetch-subtitles.py — 練習区間のフル字幕（英語）を取得してキャッシュする。
#
# 方式（このVMで実証済み）:
#   1. youtubei player API を ANDROID クライアント文脈で叩き、
#      captions.playerCaptionsTracklistRenderer.captionTracks を得る。
#   2. 選んだトラックの baseUrl（署名付き timedtext URL）に &fmt=json3 を
#      付けて取得し、時刻つきイベントに正規化する。
#
# 経緯メモ（2026-12-01 実測）:
#   - yt-dlp はこのVMでは bot 判定（"Sign in to confirm you're not a bot"）。
#   - watch ページの player response からも captionTracks は取れるが、
#     その baseUrl は PoToken 必須化のため中身が空（HTTP 200 / 0 bytes）で使えない。
#   - youtubei でも IOS / TVHTML5 クライアントは LOGIN_REQUIRED で弾かれるが、
#     ANDROID クライアントは通り、timedtext も実データを返す。
#   - timedtext の baseUrl には fmt=srv3 が含まれており、&fmt=json3 の「追加」は
#     先勝ちで効かない（XMLが返る）。fmt は必ず「置換」すること。
#   - それでも LOGIN_REQUIRED が断続的に返ることがあるため再試行する。
#   - 未署名の api/timedtext（type=list 等）は空を返すので使わない。
#
# 使い方:
#   python3 tools/fetch-subtitles.py              # data.json の全区間の動画を取得
#   python3 tools/fetch-subtitles.py VIDEOID ...  # 指定した動画だけ
#   python3 tools/fetch-subtitles.py --force      # 成功キャッシュも取り直す
#
# 出力: .cache/subtitles/<videoId>.json（ローカルのみ。リポジトリには入れない）
#   { videoId, fetchedAt, status: "ok"|"no-track"|"error", reason,
#     track: { kind: "manual"|"asr", languageCode, name } | null,
#     events: [{ t: 秒(float), d: 秒(float), text }] }
# 字幕が無い・失敗した動画は status と reason を記録し、24時間は再取得しない。
# 翻訳は作らない。このスクリプトが扱うのは英語字幕のみ。
import json
import re
import subprocess
import sys
import time
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
CACHE_DIR = ROOT / ".cache" / "subtitles"
DATA_JSON = ROOT / "data.json"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")
INNERTUBE_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8"  # YouTubeクライアント共通の公開キー
ANDROID_CONTEXT = {
    "client": {
        "clientName": "ANDROID",
        "clientVersion": "20.10.38",
        "androidSdkVersion": 30,
        "clientScreen": "WATCH",
        "hl": "en",
    }
}
FAIL_RETRY_SEC = 24 * 3600


def curl(url: str, post_json: dict | None = None) -> str:
    cmd = ["curl", "-s", "-m", "60", "-A", UA]
    data = None
    if post_json is not None:
        cmd += ["-H", "Content-Type: application/json", "-X", "POST", "-d", "@-"]
        data = json.dumps(post_json)
    cmd.append(url)
    r = subprocess.run(cmd, input=data, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"curl failed rc={r.returncode}: {r.stderr.strip()[:200]}")
    return r.stdout


BACKOFF_SEC = [8, 15, 25, 40, 60, 90, 120]


def fetch_player_response(video_id: str) -> dict:
    """youtubei player API（ANDROID文脈）から player response を取る。
    LOGIN_REQUIRED（bot判定）は出口IPへのレート制限で断続的に返る
    （短時間に叩くと悪化し、時間を置くと回復する）。指数的に間隔を
    空けて再試行する。空応答・非JSONも同様に再試行対象とする。"""
    last_status = None
    for i in range(len(BACKOFF_SEC) + 1):
        raw = curl(
            f"https://www.youtube.com/youtubei/v1/player?key={INNERTUBE_KEY}",
            post_json={"context": ANDROID_CONTEXT, "videoId": video_id,
                       "contentCheckOk": True, "racyCheckOk": True})
        try:
            pr = json.loads(raw)
        except json.JSONDecodeError:
            pr = None
        if pr is not None:
            last_status = (pr.get("playabilityStatus") or {}).get("status")
            if last_status != "LOGIN_REQUIRED":
                return pr
        if i < len(BACKOFF_SEC):
            time.sleep(BACKOFF_SEC[i])
    raise RuntimeError(
        f"bot wall persisted after {len(BACKOFF_SEC) + 1} attempts (last status={last_status})")


def pick_track(tracks: list) -> dict | None:
    """手動 en > 自動生成 en > en-* の順で選ぶ。"""
    def lang(t):
        return (t.get("languageCode") or "").lower()
    def is_asr(t):
        return t.get("kind") == "asr" or (t.get("vssId") or "").startswith("a.")
    en = [t for t in tracks if lang(t) == "en"]
    manual = [t for t in en if not is_asr(t)]
    if manual:
        return {"track": manual[0], "kind": "manual"}
    if en:
        return {"track": en[0], "kind": "asr"}
    en_any = [t for t in tracks if lang(t).startswith("en")]
    if en_any:
        m2 = [t for t in en_any if not is_asr(t)]
        chosen = m2[0] if m2 else en_any[0]
        return {"track": chosen, "kind": "asr" if is_asr(chosen) else "manual"}
    return None


def fetch_events(base_url: str) -> list:
    # baseUrl には fmt=srv3 が既に含まれており、&fmt=json3 を「追加」しても
    # 先勝ちで XML が返ってしまう。fmt パラメータを置換して json3 を確実に指定する。
    parts = urllib.parse.urlparse(base_url)
    q = [(k, v) for k, v in urllib.parse.parse_qsl(parts.query) if k != "fmt"]
    q.append(("fmt", "json3"))
    url = urllib.parse.urlunparse(parts._replace(query=urllib.parse.urlencode(q)))
    raw = ""
    for attempt in range(3):
        raw = curl(url)
        if raw.strip():
            break
        time.sleep(3)
    if not raw.strip():
        raise RuntimeError("timedtext response empty")
    if raw.lstrip().startswith("<"):
        raise RuntimeError("timedtext returned XML instead of json3 (fmt replacement failed)")
    data = json.loads(raw)
    events = []
    for ev in data.get("events", []):
        segs = ev.get("segs")
        if not segs:
            continue
        text = "".join(s.get("utf8", "") for s in segs)
        text = re.sub(r"\s+", " ", text).strip()
        if not text:
            continue
        events.append({
            "t": round(ev.get("tStartMs", 0) / 1000, 3),
            "d": round(ev.get("dDurationMs", 0) / 1000, 3),
            "text": text,
        })
    # 同一開始時刻・同一文の重複（ASRで発生）を除く
    seen = set()
    uniq = []
    for e in events:
        key = (e["t"], e["text"])
        if key in seen:
            continue
        seen.add(key)
        uniq.append(e)
    uniq.sort(key=lambda e: e["t"])
    return uniq


def fetch_one(video_id: str) -> dict:
    now = datetime.now(timezone.utc).isoformat()
    base = {"videoId": video_id, "fetchedAt": now, "track": None, "events": []}
    try:
        pr = fetch_player_response(video_id)
        status = (pr.get("playabilityStatus") or {}).get("status")
        renderer = ((pr.get("captions") or {}).get("playerCaptionsTracklistRenderer") or {})
        tracks = renderer.get("captionTracks") or []
        if not tracks:
            reason = f"no caption tracks (playability={status})"
            return {**base, "status": "no-track", "reason": reason}
        picked = pick_track(tracks)
        if not picked:
            langs = sorted({t.get("languageCode") for t in tracks})
            return {**base, "status": "no-track",
                    "reason": f"no English track (available: {langs})"}
        track = picked["track"]
        events = fetch_events(track["baseUrl"])
        if not events:
            return {**base, "status": "error", "reason": "caption events empty after fetch"}
        name = ((track.get("name") or {}).get("simpleText")
                or " ".join(r.get("text", "") for r in (track.get("name") or {}).get("runs", [])))
        return {**base, "status": "ok", "reason": None,
                "track": {"kind": picked["kind"],
                          "languageCode": track.get("languageCode"),
                          "name": name},
                "events": events}
    except Exception as e:  # 失敗は記録して続行（字幕を捏造しない）
        return {**base, "status": "error", "reason": f"{type(e).__name__}: {e}"[:300]}


def fresh_enough(path: Path, force: bool) -> bool:
    if force or not path.exists():
        return False
    try:
        cached = json.loads(path.read_text("utf8"))
    except Exception:
        return False
    if cached.get("status") == "ok":
        return True
    try:
        ts = datetime.fromisoformat(cached.get("fetchedAt"))
        return (datetime.now(timezone.utc) - ts).total_seconds() < FAIL_RETRY_SEC
    except Exception:
        return False


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    force = "--force" in sys.argv
    if args:
        video_ids = args
    else:
        data = json.loads(DATA_JSON.read_text("utf8"))
        video_ids = sorted({s["videoId"] for s in data["segments"] if s.get("videoId")})
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    results = {"ok": [], "cached": [], "no-track": [], "error": []}
    for i, vid in enumerate(video_ids):
        path = CACHE_DIR / f"{vid}.json"
        if fresh_enough(path, force):
            results["cached"].append(vid)
            continue
        res = fetch_one(vid)
        path.write_text(json.dumps(res, ensure_ascii=False, indent=1), "utf8")
        key = res["status"] if res["status"] in results else "error"
        results[key].append(vid if res["status"] == "ok" else f"{vid}: {res.get('reason')}")
        print(f"[{i + 1}/{len(video_ids)}] {vid} -> {res['status']}"
              f"{' (' + str(res.get('reason')) + ')' if res.get('reason') else ''}"
              f" events={len(res.get('events', []))}", flush=True)
        time.sleep(6)  # レート制限を悪化させないための間隔
    print(json.dumps({k: (len(v) if k != "error" else v) for k, v in results.items()},
                     ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
