/* ============================================================
   操作画面（docs/plan/spec/Spec-ui.md）
   素の JavaScript。ビルド無し・外部の読み込み無し。ブラウザと Node の
   どちらでも読める書き方にして、DOM に触れない部分を Node の組み込みの
   試験（camera/web/tests/web.test.js）で確かめる。

   ここで守る 4 つ
   1. **押している間だけ動く。**押した瞬間に `hold` を送り、`ui_hold_period_ms`
      ごとに送り続け、離したとき（`pointerup` / `pointercancel` /
      `lostpointercapture` / ページが隠れた / ページを閉じた）に `release` を送る。
   2. **映像はブラウザ側で拡大しない。**ズームは `{"t":"zoom"}` を送るだけで、
      見えている倍率は `state.zoom`（camera/hve_camera/control.py が持つ）だけを使う
      （spec §1.5・protocol §2.1）。**静止画は別**で、表示中だけその端末のブラウザの中で
      拡大・移動する（CSS の transform。`{"t":"zoom"}` は送らない。spec §1.5.1）。
   3. **速度スライダーの位置は保存しない。**画面を開くたびに設定の初期値から
      始める（spec §1）。
   4. **スライダーの値は保存しない。ヨーの向きは `state.yaw_deg`（原点の前は null）をそのまま出し、
      原点はカメラモジュールが自分で取る（spec §1.4・yaw-home §4。WP-UI-07）。
      取り直しは「ヨーの原点を取り直す」で `yaw_rehome` を送る。**
   ============================================================ */

/* --- 画面が使う値（names §5。仮値） --- */
const ui_hold_period_ms = 100;    // `hold` を送り続ける周期
const ui_state_timeout_ms = 1000; // `state` がこの時間届かないと「接続切れ」
const ui_tick_ms = 500;           // 画面が見直す周期
const video_probe_ms = 1500;      // 映像：配信が居るかを見直す周期（映像が来るまで・途絶えたあいだ「映像がありません」を出し続ける）
const video_probe_fail_count = 2; // 映像：確かめがこの回数続けて失敗したら「映像がありません」を出す（1 回では出さない）
const zoom_max = 4;               // デジタルズームの上限
const zoom_step = 0.5;            // 「＋」「−」の 1 段
const lift_gauge_full_mm = 1800;  // 高さのゲージの満量（上端が未設定のあいだ）

/* 軸 → 速度の設定の項目。`pitch_up` と `pitch_down` は同じ枠（spec §1） */
const AXIS_SETTING = {
  lift_up: 'lift_up', lift_down: 'lift_down',
  pitch_up: 'pitch', pitch_down: 'pitch',
  yaw_left: 'yaw', yaw_right: 'yaw',
};

/* 停止理由の文言（names §3。モックアップの REASON を元にした。**文言は仮**） */
const REASON_TEXT = {
  CEILING_NEAR: ['ng', '天井が近いため上昇できません'],
  CEILING: ['ng', '天井の許可が得られないため上昇できません'],
  CEILING_STALE: ['ng', '天井センサの値が届かないため上昇できません'],
  HEIGHT_UNKNOWN: ['ng', '高さが分からないため上昇できません。一度下端まで下げてください'],
  ENCODER_STALL: ['warn', 'エンコーダが回らないため停止しました。反対方向へは動かせます'],
  LINK_LOST: ['ng', '昇降部と繋がっていません。昇降できません'],
  MAX_RUN: ['warn', '同じ方向へ動き続けた時間が上限を超えたため停止しました。反対方向へは動かせます'],
  TOP: ['warn', '上端に達しました'],
  BOTTOM: ['warn', '下端です'],
  HOLD_TIMEOUT: ['warn', '操作が途絶えたため停止しました'],
  CMD_TIMEOUT: ['warn', '昇降部への操作が途絶えたため停止しました'],
  AXIS_LIMIT: ['warn', '可動範囲の端です'],
  OWNER_GONE: ['warn', '操作していた画面が閉じたため停止しました'],
  IO_LOST: ['ng', 'Arduino から応答がありません。ヨー・ピッチ・天井の測定が使えません'],
  // 測定機構の #4e。**確認はこの画面ではできない**（ボタンを出さない。spec Spec-ui §0.2）
  ARM_LINK: ['ng', '測定機構と通信できません。昇降部の画面で確認してください'],
  // 「目標の高さへ」「下端へ」（spec Spec-ui §1.7。WP-CAM-17）
  ARRIVED: ['ok', '着きました'],
  TARGET_RANGE: ['ng', '目標の高さが範囲の外です（止まりました）'],
  PREEMPTED: ['warn', '別の操作に取って代わられました（止まりました）'],
};

/* 上端の閾値が未設定のあいだの表示（spec Spec-safety.md §2 #2a。昇降部の画面と同じ文言） */
const TOP_DETECT_OFF_TEXT = '上端が未設定（開発中）';

/* 省電力中に映像の上へ重ねる文言（spec Spec-power.md §2・DetailedDesign-power.md §6） */
const POWER_SAVING_TEXT = '省電力中です。操作すると戻ります。機体の無線が無くなると電源を切ります';

/* --- DOM に触れない部分（Node の試験で見る） --- */

/** 送る `hold` の JSON（protocol §2.1） */
function holdMessage(axis, speed) {
  return {t: 'hold', axis: axis, speed: Number(speed)};
}

/** 送る `release` の JSON */
function releaseMessage() {
  return {t: 'release'};
}

/** 送る `lift_goto` の JSON（protocol §4.1）。`target` は目標の高さ、`bottom` は下端へ。 */
function liftGotoMessage(id, mode, targetMm, speed) {
  const message = {t: 'lift_goto', id: String(id), mode: String(mode), speed: Number(speed)};
  if (mode === 'target') message.target_mm = Number(targetMm);
  return message;
}

/** `lift_goto` の速さ。向きに応じて上昇・下降のスライダーの値を使う（spec §1.7）。「下端へ」は下降。 */
function liftGotoSpeed(mode, targetMm, currentHeight, speeds) {
  if (mode === 'bottom') return speedFor('lift_down', speeds);
  const target = Number(targetMm);
  const height = Number(currentHeight);
  if (!isFinite(height)) return speedFor('lift_up', speeds);
  return target >= height ? speedFor('lift_up', speeds) : speedFor('lift_down', speeds);
}

/** `lift_goto` を送り止めるべきか。自分の `id` で `MOVING` 以外、または `id` が自分のものでなくなった時（protocol §4.1）。 */
function liftGotoFinished(liftGoto, ownId) {
  if (!liftGoto || typeof liftGoto !== 'object') return true;
  if (ownId === null || ownId === undefined || ownId === '') return true;
  if (liftGoto.id !== ownId) return true;
  return liftGoto.status !== 'MOVING';
}

/** 送る `zoom` の JSON。**ブラウザ側は拡大しない**（spec §1.5） */
function zoomMessage(level) {
  return {t: 'zoom', level: Number(level)};
}

/** 送る `touch` の JSON。**操作したことだけをカメラ部に知らせる**（省電力から戻す。DetailedDesign-power.md §1・§6） */
function touchMessage() {
  return {t: 'touch'};
}

/**
 * 省電力の重ね表示の文言（DetailedDesign-power.md §6）。
 * `state.power.mode` が `saving` のときだけ出し、**`state.power` が無い（古いアプリ）ときは何も出さない**
 */
function powerText(power) {
  return power && power.mode === 'saving' ? POWER_SAVING_TEXT : null;
}

/** 送る `yaw_rehome` の JSON。**ヨーの原点を捨てて探し直す**（人だけが送れる。yaw-home §4） */
function yawRehomeMessage() {
  return {t: 'yaw_rehome'};
}

/**
 * ヨーの原点取りの表示（`state.yaw_home`）。探している間・見つからないとき・センサが読めないときだけ出す。
 * 取れたあと（`DONE`）と古いアプリ（欄が無い）では何も出さない。
 */
function yawHomeText(yawHome) {
  if (yawHome === 'SEARCHING' || yawHome === 'PAUSED') return '原点を探しています';
  if (yawHome === 'FAILED') return '原点が見つからない（取り直しで探し直す）';
  if (yawHome === 'NO_SENSOR') return '原点のセンサが読めない';
  return null;
}

/** 白線の状態と生の値の表示（`state.yaw_line`・`yaw_line_raw`）。どちらも無い（古いアプリ・読めない）ときは出さない */
function yawLineText(yawLine, yawLineRaw) {
  const raw = typeof yawLineRaw === 'number' && isFinite(yawLineRaw) ? ` raw ${yawLineRaw}` : '';
  if (yawLine === true) return `白線 白${raw}`;
  if (yawLine === false) return `白線 黒${raw}`;
  return raw ? `白線 ?${raw}` : null;
}

/**
 * ヨーの向きの文言。`yaw_deg` が数でなければ（原点の前は null・古いアプリは無い）「—」。
 * **原点の前に 0° と出さない**（0° は「機体の前」を意味するため。spec §1.4）
 */
function yawText(yawDeg) {
  if (typeof yawDeg !== 'number' || !isFinite(yawDeg)) return '—';
  return `${yawDeg.toFixed(1)}°`;
}

/** ss など別の持ち主が動かしている間の表示（`state.busy_label`）。無い・空なら何も出さない */
function busyText(busyLabel) {
  return typeof busyLabel === 'string' && busyLabel !== '' ? busyLabel : null;
}

/** 「＋」「−」で次に送る倍率。1〜`zoom_max` に丸め `zoom_step` の倍数にそろえる */
function zoomTarget(current, delta) {
  const from = isFinite(Number(current)) && Number(current) > 0 ? Number(current) : 1;
  const step = Number(delta) > 0 ? Math.abs(Number(delta)) : -Math.abs(Number(delta) || 0);
  const snapped = Math.round((from + step) / zoom_step) * zoom_step;
  return Math.min(zoom_max, Math.max(1, Math.round(snapped * 1000) / 1000));
}

/**
 * 静止画の拡大したあとの、ずらせる範囲（画面の px。中央からの片側の最大）。
 * 静止画は `object-fit: contain` で枠に収まって出る（実際の大きさ＝natural を枠に合わせた大きさ）。
 * 拡大した大きさが枠より大きい分だけずらせる（端が枠の内側に入らない範囲。小さいうちは 0）。
 */
function snapPanLimit(scale, boxW, boxH, naturalW, naturalH) {
  const s = Number(scale) > 0 ? Number(scale) : 1;
  const nw = Number(naturalW) > 0 ? Number(naturalW) : 0;
  const nh = Number(naturalH) > 0 ? Number(naturalH) : 0;
  const bw = Number(boxW) > 0 ? Number(boxW) : 0;
  const bh = Number(boxH) > 0 ? Number(boxH) : 0;
  if (nw === 0 || nh === 0 || bw === 0 || bh === 0) return {x: 0, y: 0};
  const fit = Math.min(bw / nw, bh / nh);
  return {
    x: Math.max(0, (nw * fit * s - bw) / 2),
    y: Math.max(0, (nh * fit * s - bh) / 2),
  };
}

/** ずれ（px）を `snapPanLimit` の範囲に収める */
function clampPan(x, y, limit) {
  const clamp = (value, max) => Math.min(max, Math.max(-max, isFinite(Number(value)) ? Number(value) : 0));
  return {x: clamp(x, limit.x) + 0, y: clamp(y, limit.y) + 0};
}

/** 軸 → 送る速度。`pitch_*` は `pitch`・`yaw_*` は `yaw` を見る */
function speedFor(axis, speeds) {
  const key = AXIS_SETTING[axis];
  const value = key ? Number((speeds || {})[key]) : NaN;
  return isFinite(value) ? value : 0;
}

/**
 * スライダーの範囲と初期位置（spec §1）。
 * **範囲は設定の下限〜上限、位置は設定の初期値。**画面を開くたびに初期値から始める
 */
function sliderSpec(setting, step) {
  const values = setting || {};
  return {
    min: Number(values.min),
    max: Number(values.max),
    step: Number(step),
    value: Number(values.init),
  };
}

/** 速度の数値の書式（`%`・`mm/s` は整数・`deg/s` は小数 1 桁） */
function formatSpeed(value, unit) {
  const number = Number(value);
  const text = (unit === '%' || unit === 'mm/s') ? String(Math.round(number)) : number.toFixed(1);
  return `${text} ${unit}`;
}

/** 映像（`hve_video` の `/stream`）の URL。**宿主は画面と同じ**（protocol §2.4） */
function streamUrl(protocol, hostname, port) {
  return `${protocol}//${hostname}:${port}/stream`;
}

/** 停止理由 → `{色, 文言}`。帯を出さないものは `null` */
function reasonText(reason) {
  if (!reason || reason === 'NONE' || reason === 'CMD_STOP') return null;
  const known = REASON_TEXT[reason];
  if (known) return {cls: known[0], text: known[1]};
  return {cls: 'warn', text: `止まりました（理由が分かりません: ${reason}）`};
}

/**
 * 天井のバッジの `{色, 文言}`。昇降部の判定（`reason`）があればそれで出し、
 * 無ければ自分で測った `status` で出す（protocol §4）
 */
function ceilingText(ceiling) {
  const value = ceiling || {};
  const hasMm = value.mm !== null && value.mm !== undefined;
  if (value.reason !== null && value.reason !== undefined) {
    if (value.reason === 'OUT_OF_RANGE') return {cls: '', text: '天井 範囲外'};
    if (value.reason === 'CEILING_STALE' || !hasMm) return {cls: 'ng', text: '天井 値なし'};
    if (value.reason === 'CEILING_NEAR') return {cls: 'warn', text: `天井 ${value.mm} mm`};
    return {cls: '', text: `天井 ${value.mm} mm`};
  }
  if (value.status === 'MEASURED' && hasMm) return {cls: '', text: `天井 ${value.mm} mm`};
  if (value.status === 'TOO_NEAR') return {cls: 'warn', text: '天井 近すぎ'};
  if (value.status === 'NO_ECHO') return {cls: '', text: '天井 範囲外'};
  return {cls: 'ng', text: '天井 値なし'};
}

/**
 * 単体の操作（昇降部の画面・物理ボタン）が持ち主のとき、天井を使っていない理由のバッジ。
 * 持ち主がそれで `lift.ceiling_standalone` が `USE` でない（`SETTING_OFF`／`NO_SOURCE`）ときだけ
 * `{色, 文言}`、それ以外（ほかの持ち主・`USE`・無い・知らない値）は `null`（今の天井の表示のまま）。
 * 昇降部の設定 `ceiling_standalone` のこと（spec Spec-ui §2.2・protocol-modules §2.5）
 */
function standaloneCeilingText(lift) {
  const value = lift || {};
  if (value.owner !== 'ui' && value.owner !== 'button') return null;
  if (value.ceiling_standalone === 'SETTING_OFF') return {cls: 'warn', text: '天井: 使わない（設定が切）'};
  if (value.ceiling_standalone === 'NO_SOURCE') return {cls: 'warn', text: '天井: 使わない（通信なし）'};
  return null;
}

/** 上端の検知の表示。`top_detect` が `true` でなければ「上端が未設定（開発中）」（#2a）。出さないときは `null` */
function topDetectText(lift) {
  const value = lift || {};
  return value.top_detect === true ? null : TOP_DETECT_OFF_TEXT;
}

/** アームの制御器が持ち主で `busy_label` が無いときの表示 */
const ARM_OWNER_LABEL = 'アームの制御器';

/** 自分（カメラモジュール）の名前。`hello` の `name`・`params.toml` の `module_name` と同じ（names.md） */
const OWN_MODULE_NAME = 'hve-cam';

/** 昇降の操作の持ち主の表示。`module`＝上部モジュール（名前は `ownerName`。`hve-cam` は自分）・
    `ui`＝昇降部の画面・`button`＝物理ボタン・`null`＝なし。
    他の上部モジュールは、`modules` にある自分の `busy_label` を出し、無ければ名前を出す
    （名前を決め打ちで持たない。protocol-modules §1.1） */
function ownerText(owner, ownerName, modules) {
  if (owner === 'module') {
    if (ownerName === undefined || ownerName === null || ownerName === OWN_MODULE_NAME) {
      return '持ち主 カメラモジュール';
    }
    const list = Array.isArray(modules) ? modules : [];
    const found = list.find((m) => m && m.name === ownerName);
    const label = found && typeof found.busy_label === 'string' && found.busy_label !== ''
      ? found.busy_label : ownerName;
    return `持ち主 ${label}`;
  }
  if (owner === 'arm') {
    // アームの制御器（`owner_name` は `fk-arm`）。`busy_label` が無ければ決まった名前
    const list = Array.isArray(modules) ? modules : [];
    const found = list.find((m) => m && m.name === ownerName);
    const label = found && typeof found.busy_label === 'string' && found.busy_label !== ''
      ? found.busy_label : ARM_OWNER_LABEL;
    return `持ち主 ${label}`;
  }
  if (owner === 'ui') return '持ち主 昇降部の画面';
  if (owner === 'button') return '持ち主 物理ボタン（点検）';
  return '持ち主 なし';
}

/** 測定機構の腕が格納位置にないとき（`arm.out === true`）だけ出す。出さないときは `null`
    （`false`・`null`＝分からないは出さない。Spec-ui §1.6） */
function armText(arm) {
  return arm && arm.out === true ? '腕が出ています' : null;
}

/** 原点の前（高さが読めない）に、通信できていて腕が出ている（`link: true`・`out: true`）ときの警告。
    出さないときは `null`。止めない（#4e と取り違えない。Spec-ui §1.6・protocol-arm §8） */
function armHomeText(lift, arm) {
  const heightUnknown = lift && lift.height_ok === false;
  return heightUnknown && arm && arm.link === true && arm.out === true
    ? '腕が出ています。下げる前に腕を格納してください' : null;
}

/** 物理ボタンが持ち主の間だけ出す注意（遠隔からは動かせない。Spec-ui §0.3）。出さないときは `null` */
function buttonNoteText(owner) {
  return owner === 'button' ? '物理ボタンで操作中（遠隔からは動かせません）' : null;
}

/** 昇降部の画面を開いている台数の表示 */
function liftUiText(count) {
  const number = Number(count);
  return `昇降部の画面 ${isFinite(number) ? number : '—'}`;
}

/** 昇降部へのリンク。IP が分からないとき（名前が解決できない・偽物）は `null` */
function liftLink(ip) {
  if (typeof ip !== 'string' || ip === '' || !/^[0-9A-Za-z.:\-]+$/.test(ip)) return null;
  return {href: `http://${ip}/`, text: `昇降部 ${ip}`};
}

/** 静止画（`hve_video` の `/snapshot`）の URL。**宿主は画面と同じ・ポートは映像と同じ**（spec §1.5.1） */
function snapshotUrl(protocol, hostname, port) {
  return `${protocol}//${hostname}:${port}/snapshot`;
}

/** 昇降の状態の表示。動いている間は目標と測った速さ [mm/s]（`speed_meas` が無ければ目標だけ） */
function liftStateText(lift) {
  const value = lift || {};
  if (value.dir === 'up' || value.dir === 'down') {
    const word = value.dir === 'up' ? '上昇中' : '下降中';
    const target = Number(value.speed);
    if (!isFinite(target)) return `${word}`;
    // `speed_meas` が無い（`null` を含む）ときは目標だけ
    if (value.speed_meas === null || value.speed_meas === undefined) return `${word} ${Math.round(target)} mm/s`;
    const meas = Number(value.speed_meas);
    if (!isFinite(meas)) return `${word} ${Math.round(target)} mm/s`;
    return `${word} ${Math.round(target)} mm/s（測定 ${Math.round(meas)} mm/s）`;
  }
  return value.bottom ? '停止中・下端' : '停止中';
}

/** 高さの OSD の文言。読めない値と値なしを区別する */
function heightText(lift) {
  const value = lift || {};
  if (value.height_ok === false) return '高さ 読めない';
  if (value.height_mm === null || value.height_mm === undefined) return '高さ —';
  return `高さ ${Math.round(value.height_mm)} mm`;
}

/**
 * その軸のボタンを薄くするか。
 * 昇降部と切れている・天井の判定が `ok: false` のときは上昇（判定が無いだけでは薄くしない）、
 * 下端のときは下降
 */
function holdBlocked(state, axis) {
  const value = state || {};
  const lift = value.lift || {};
  const ceiling = value.ceiling || {};
  if (axis === 'lift_up') return lift.link !== 'ok' || ceiling.ok === false;
  if (axis === 'lift_down') return lift.bottom === true;
  return false;
}

/** `state` が `ui_state_timeout_ms` 届かないか（「接続切れ」を出す） */
function stateStale(last_at_ms, now_ms, timeout_ms) {
  if (last_at_ms === null || last_at_ms === undefined) return true;
  return now_ms - last_at_ms > Number(timeout_ms);
}

/* --- 画面の状態 --- */

let socket = null;          // カメラ部との WS
let last_state = null;      // 最後に受けた `state`
let last_state_at_ms = null;// 受けた時刻（performance.now()）
let current_settings = null;// GET /api/settings の結果
let current_speeds = null;  // 軸ごとのスライダーの値
let hold_timer = null;      // `hold` を送り続けるタイマー
let hold_axis = null;       // いま押している軸
let goto_timer = null;      // `lift_goto` を送り続けるタイマー
let goto_id = null;         // いま動かしている `lift_goto` の `id`
let goto_mode = null;       // `target` か `bottom` か
let goto_seen = false;      // 自分の `id` の `state.lift_goto` を見たか（古い記録で止めない）
let video_port = null;      // 映像のポート（`state` から。静止画も同じポート）
let video_probe_timer = null;
let video_probe_failures = 0; // 確かめが続けて失敗した回数
let sliders = null;
let outs = null;

const $ = (id) => document.getElementById(id);

function nowMs() {
  return performance.now();
}

/* --- カメラ部とのやりとり --- */

function send(message) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function connect() {
  if (socket) return;
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  try {
    socket = new WebSocket(`${scheme}//${location.host}/ws`);
  } catch (error) {
    socket = null;
    return;
  }
  socket.addEventListener('message', (event) => {
    let data = null;
    try {
      data = JSON.parse(event.data);
    } catch (error) {
      return;
    }
    if (!data || data.t !== 'state') return;
    last_state = data;
    last_state_at_ms = nowMs();
    // 設定画面の「ヨーの原点取りのセンサ」の今の値・白かは state から常に更新する（spec §2.4）
    if (typeof updateYawLineLive === 'function') updateYawLineLive(data);
    render();
  });
  // 切れても繋ぎ直す（切るのは正常なので待たない。protocol §1）
  socket.addEventListener('close', () => {
    socket = null;
    // WS が切れたら移動中をやめる（繋ぎ直しても送り直さない。protocol §4.1）
    endGoto(false);
  });
}

function loadSettings() {
  fetch('/api/settings')
    .then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
    .then((body) => {
      current_settings = body.settings;
      applySettings(body.settings);
    })
    .catch(() => {
      /* 読めなかったときは HTML に書いた既定のまま動かし、次の見直しのときに読み直す */
    });
}

/* --- 速度スライダー --- */

function unitOf(key) {
  const axis = SETTING_AXES.find((item) => item.key === key);
  return axis ? axis.unit : '';
}

/** 範囲＝下限〜上限、位置＝初期値にしてスライダーを作り直す */
function applySettings(settings) {
  if (!sliders) return;
  current_speeds = {};
  for (const axis of SETTING_AXES) {
    const slider = sliders[axis.key];
    if (!slider) continue;
    const spec = sliderSpec((settings || {})[axis.key], axis.step);
    slider.min = String(spec.min);
    slider.max = String(spec.max);
    slider.step = String(spec.step);
    slider.value = String(spec.value);
    current_speeds[axis.key] = spec.value;
    outs[axis.key].textContent = formatSpeed(spec.value, axis.unit);
  }
}

/* --- 押している間だけ動く --- */

function sendHold() {
  if (!hold_axis) return;
  send(holdMessage(hold_axis, speedFor(hold_axis, current_speeds || {})));
}

/** 押した。`hold` を送り続けて、区切りごとの `hold_timeout_ms` を超えても動かしたままにする */
function startHold(axis) {
  if (hold_axis === axis) return;
  endHold();
  endGoto(false); // 上昇・下降のボタンは「目標の高さへ」と替わる（spec §1.7）
  hold_axis = axis;
  sendHold();
  hold_timer = setInterval(sendHold, ui_hold_period_ms);
}

/* --- 目標の高さへ・下端へ（spec §1.7。WP-CAM-17） --- */

function makeGotoId() {
  const buf = new Uint8Array(4);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(buf);
  else for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(Math.random() * 256);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 送る `lift_goto` を 1 回作る。速さは現在のスライダーから都度取る（動いている間に変えたら替わる） */
function sendGoto() {
  if (!goto_id) return;
  const heights = last_state && last_state.lift ? last_state.lift.height_mm : null;
  const input = $('gotoTarget');
  const target = input && input.value !== '' ? Number(input.value) : null;
  send(liftGotoMessage(goto_id, goto_mode, target, liftGotoSpeed(goto_mode, target, heights, current_speeds || {})));
}

/** 「目標の高さへ」または「下端へ」を押し始める。**1 回押すと着くまで送り続ける**（spec §1.7） */
function startGoto(mode) {
  if (mode === 'target') {
    const raw = $('gotoTarget').value;
    if (raw === '' || !Number.isFinite(Number(raw))) return;
  }
  endHold();
  endGoto(false); // もう一方の「へ」ボタンは替わる
  goto_id = makeGotoId();
  goto_mode = mode;
  goto_seen = false;
  sendGoto();
  goto_timer = setInterval(sendGoto, ui_hold_period_ms);
}

/** `lift_goto` をやめる。`sendRelease` が真なら `release` を送る（「停止」ボタン用） */
function endGoto(sendRelease) {
  if (goto_timer !== null) {
    clearInterval(goto_timer);
    goto_timer = null;
  }
  if (!goto_id) return;
  goto_id = null;
  goto_mode = null;
  goto_seen = false;
  if (sendRelease) send(releaseMessage());
}

/** 離した。`release` を送る（送らないとカメラ部は `hold_timeout_ms` まで動き続ける） */
function endHold() {
  if (hold_timer !== null) {
    clearInterval(hold_timer);
    hold_timer = null;
  }
  if (!hold_axis) return;
  hold_axis = null;
  send(releaseMessage());
}

function bindHoldButtons() {
  document.querySelectorAll('.hold').forEach((button) => {
    const axis = button.dataset.axis;
    button.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      if (button.setPointerCapture) button.setPointerCapture(event.pointerId);
      button.classList.add('on');
      startHold(axis);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((name) => {
      button.addEventListener(name, () => {
        button.classList.remove('on');
        endHold();
      });
    });
    button.addEventListener('contextmenu', (event) => event.preventDefault());
  });
}

/* --- 静止画（spec §1.5.1。押した端末だけ・映像の上に重ねる） --- */

/* 静止画の見え方（その端末の中だけ。映像の倍率・カメラ部・ほかの端末には送らない） */
let snap_scale = 1;
let snap_x = 0;
let snap_y = 0;
let snap_drag = null; // ドラッグ中: {id, x, y}（直前の指の位置）

function snapLimit(scale) {
  const box = $('snapshot');
  const image = $('snapImage');
  return snapPanLimit(scale, box.clientWidth, box.clientHeight, image.naturalWidth, image.naturalHeight);
}

function applySnapView() {
  const pan = clampPan(snap_x, snap_y, snapLimit(snap_scale));
  snap_x = pan.x;
  snap_y = pan.y;
  $('snapImage').style.transform = `translate(${snap_x}px, ${snap_y}px) scale(${snap_scale})`;
  $('snapZLvl').textContent = `${snap_scale.toFixed(1)}×`;
}

function resetSnapView() {
  snap_scale = 1;
  snap_x = 0;
  snap_y = 0;
  snap_drag = null;
  applySnapView();
}

/** 静止画の倍率を 1 段変える（delta=0 は 1 倍に戻す）。映像の `zoom_max`・`zoom_step` を使い回す */
function snapZoom(delta) {
  snap_scale = delta === 0 ? 1 : zoomTarget(snap_scale, delta);
  applySnapView();
}

function bindSnapshotZoom() {
  $('snapZIn').addEventListener('click', () => snapZoom(zoom_step));
  $('snapZOut').addEventListener('click', () => snapZoom(-zoom_step));
  $('snapZLvl').addEventListener('click', () => snapZoom(0));
  const box = $('snapshot');
  box.addEventListener('pointerdown', (event) => {
    if (event.target.closest && event.target.closest('button')) return;
    snap_drag = {id: event.pointerId, x: event.clientX, y: event.clientY};
    if (box.setPointerCapture) box.setPointerCapture(event.pointerId);
  });
  box.addEventListener('pointermove', (event) => {
    if (!snap_drag || snap_drag.id !== event.pointerId) return;
    snap_x += event.clientX - snap_drag.x;
    snap_y += event.clientY - snap_drag.y;
    snap_drag.x = event.clientX;
    snap_drag.y = event.clientY;
    applySnapView();
  });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((name) => {
    box.addEventListener(name, () => { snap_drag = null; });
  });
  addEventListener('resize', applySnapView);
}

/** 静止画を取り寄せて重ねて出す。映像のポートが分からないうちは何もしない */
function openSnapshot() {
  if (video_port === null) return;
  const image = $('snapImage');
  resetSnapView();
  $('snapMsg').textContent = '取得中…';
  $('snapMsg').style.display = '';
  image.style.visibility = 'hidden';
  image.src = snapshotUrl(location.protocol, location.hostname, video_port);
  $('snapshot').classList.add('show');
}

function closeSnapshot() {
  resetSnapView();
  $('snapshot').classList.remove('show');
  $('snapImage').removeAttribute('src');
}

/* --- 描画 --- */

function setBadge(element, cls, text) {
  element.className = `badge${cls ? ' ' + cls : ''}`;
  element.lastElementChild.textContent = text;
}

/**
 * 映像を `<img>` に取り付ける。
 * **フレームが来るまで `<img>` を見せない**（壊れた画像のアイコンと `alt` の文字が
 * 左に出て OSD に重なる。spec Spec-ui.md §1・§4 の「映像がありません」）。
 */
function attachStream() {
  const image = $('videoImage');
  image.classList.remove('ready');
  $('nosig').classList.add('show');
  image.src = streamUrl(location.protocol, location.hostname, video_port);
  scheduleProbe();
}

/**
 * 確かめの結果から、続けて失敗した回数と「映像がありません」を出すかを決める（純関数）。
 * 成功したら 0 に戻す。`video_probe_fail_count` 回続けて失敗するまでは出さない。
 */
function probeOutcome(failures, ok) {
  if (ok) return {failures: 0, hide: false};
  const next = failures + 1;
  return {failures: next, hide: next >= video_probe_fail_count};
}

function scheduleProbe() {
  if (video_probe_timer !== null) clearTimeout(video_probe_timer);
  video_probe_timer = setTimeout(probeStream, video_probe_ms);
}

/**
 * 配信が居るかを `video_probe_ms` ごとに見る。**MJPEG は配信が止まっても `<img>` に
 * `error` が来ず最後のフレームが残る**ので、`<img>` とは別に接続だけ試す（応答の先頭が
 * 来たらすぐ切る）。`video_probe_fail_count` 回続けて居なければ `<img>` を隠して「映像がありません」（それまでは何も変えない）、居るのに映像が無ければ取り直す。
 */
async function probeStream() {
  video_probe_timer = null;
  const image = $('videoImage');
  const controller = new AbortController();
  const giveup = setTimeout(() => controller.abort(), video_probe_ms);
  let ok = true;
  try {
    await fetch(streamUrl(location.protocol, location.hostname, video_port),
      {mode: 'no-cors', cache: 'no-store', signal: controller.signal});
    clearTimeout(giveup);
    controller.abort();
  } catch (err) {
    clearTimeout(giveup);
    ok = false;
  }
  const outcome = probeOutcome(video_probe_failures, ok);
  video_probe_failures = outcome.failures;
  if (ok) {
    if (!image.classList.contains('ready')) {
      attachStream(); // 配信が居るのに映像が無い: 取り直す（次の見直しも attachStream が入れる）
      return;
    }
  } else if (outcome.hide) {
    image.classList.remove('ready');
    $('nosig').classList.add('show');
  }
  scheduleProbe();
}

function render() {
  const state = last_state;
  if (!state) return;

  // 映像。**カメラ部が切り出して送る**ので、ブラウザ側は大きさを変えないだけ
  if (state.video_port !== undefined && state.video_port !== video_port) {
    video_port = state.video_port;
    attachStream();
  }

  const lift = state.lift || {};
  const ceiling = standaloneCeilingText(lift) || ceilingText(state.ceiling);

  setBadge($('bLink'), lift.link === 'ok' ? '' : 'ng', lift.link === 'ok' ? '昇降部' : '昇降部 切断');
  setBadge($('bCeil'), ceiling.cls, ceiling.text);
  $('bClients').lastElementChild.textContent = `端末 ${state.clients}`;
  $('bProv').style.display = state.provisional && state.provisional.length ? '' : 'none';
  const topText = topDetectText(lift);
  $('bTop').style.display = topText ? '' : 'none';
  if (topText) $('bTop').lastElementChild.textContent = topText;
  $('bOwner').lastElementChild.textContent = ownerText(lift.owner, lift.owner_name, state.modules);
  $('bLiftUi').lastElementChild.textContent = liftUiText(lift.ui_clients);
  const link = liftLink(lift.lift_ip);
  $('bLiftLink').style.display = link ? '' : 'none';
  if (link) {
    $('bLiftLink').href = link.href;
    $('bLiftLink').textContent = link.text;
  }
  $('bFake').style.display = state.fake ? '' : 'none';

  const power = powerText(state.power);
  $('bPower').classList.toggle('show', power !== null);
  $('bPower').textContent = power || '';

  $('osdH').textContent = heightText(lift);
  $('osdP').textContent = `ピッチ ${Number(state.pitch_deg).toFixed(1)}°`;
  $('cP').textContent = `↕ ${Math.round(Number(state.pitch_deg))}°`;
  const yaw = yawText(state.yaw_deg);
  $('osdY').textContent = `ヨー ${yaw}`;
  const yawHomeLine = [yawHomeText(state.yaw_home), yawLineText(state.yaw_line, state.yaw_line_raw)].filter(Boolean).join(' ');
  $('osdYawHome').style.display = yawHomeLine ? '' : 'none';
  $('osdYawHome').textContent = yawHomeLine;
  const busy = busyText(state.busy_label);
  $('osdBusy').style.display = busy !== null ? '' : 'none';
  $('osdBusy').textContent = busy || '';

  // 注意の帯は 1 本（物理ボタンの注意と腕の警告を並べる。ヘッダを伸ばさない）
  const note = [buttonNoteText(lift.owner), armHomeText(lift, state.arm) || armText(state.arm)].filter(Boolean).join(' ／ ') || null;
  $('buttonNote').className = note ? 'stopbar top show' : 'stopbar top';
  $('buttonNote').textContent = note || '';

  // 目標の高さへ・下端への着き／着かなかったは `state.lift_goto` から出す
  if (state.lift_goto && state.lift_goto.id === goto_id) goto_seen = true;
  if (goto_id && goto_seen && liftGotoFinished(state.lift_goto, goto_id)) endGoto(false);
  $('gotoStop').style.display = goto_id ? '' : 'none';
  $('gotoTargetBtn').disabled = lift.height_ok === false;
  $('gotoBottomBtn').disabled = lift.bottom === true;

  let reason = reasonText(state.reason);
  const lg = state.lift_goto;
  const lgText = lg && lg.status === 'ARRIVED' ? reasonText('ARRIVED') : null;
  const lgPreText = lg && lg.status === 'NOT_ARRIVED' ? reasonText(lg.reason) : null;
  // 着き／取って代わられたは `state.lift_goto` から出す。ただし止めた理由（state.reason）が
  // それとは違う新しい理由（たとえば ARM_LINK）に変わっていたら、そちらを出す
  const gotoReasons = ['ARRIVED', 'BOTTOM', 'CMD_STOP', 'NONE', null, undefined];
  if ((lgText || lgPreText) && gotoReasons.includes(state.reason)) reason = lgText || lgPreText;
  const bar = $('stopbar');
  if (reason) {
    bar.className = `stopbar show${reason.cls === 'ng' ? ' ng' : reason.cls === 'ok' ? ' ok' : ''}`;
    bar.textContent = reason.text;
  } else {
    bar.className = 'stopbar';
  }

  if (lift.dir === 'up' || lift.dir === 'down') $('liftState').textContent = liftStateText(lift);
  else $('liftState').textContent = lift.bottom ? '停止中・下端' : '停止中';

  document.querySelector('[data-axis=lift_up]').classList.toggle('blocked', holdBlocked(state, 'lift_up'));
  document.querySelector('[data-axis=lift_down]').classList.toggle('blocked', holdBlocked(state, 'lift_down'));

  // 高さのゲージ。上端が設定されたら上端の線と満量に使う
  // 昇降部が上端の高さを返さないことがある。値があるときだけ上端の線と満量に使う
  const hasTop = isFinite(Number(lift.top_mm)) && lift.top_mm !== null && Number(lift.top_mm) > 0;
  const full = hasTop ? Number(lift.top_mm) : lift_gauge_full_mm;
  const height = lift.height_ok === false ? 0 : Number(lift.height_mm) || 0;
  $('gFill').style.height = `${Math.min(100, Math.max(0, (height / full) * 100))}%`;
  $('gTop').style.display = hasTop ? '' : 'none';
  if (hasTop) $('gTop').style.bottom = `${Math.min(100, Math.max(0, (Number(lift.top_mm) / full) * 100))}%`;

  // 倍率は `state.zoom` からだけ取る（画面が覚えない。spec §1.5）
  $('zLvl').textContent = `${Number(state.zoom).toFixed(1)}×`;
  $('zIn').disabled = Number(state.zoom) >= zoom_max;
  $('zOut').disabled = Number(state.zoom) <= 1;
}

/** `ui_tick_ms` ごとに見直す。「接続切れ」と再接続だけ */
function tick() {
  const stale = stateStale(last_state_at_ms, nowMs(), ui_state_timeout_ms);
  $('bWs').style.display = stale ? '' : 'none';
  if (current_settings === null) loadSettings();
  if (!socket) connect();
}

/* --- 組み立て --- */

function initApp() {
  sliders = {lift_up: $('sUp'), lift_down: $('sDown'), pitch: $('sPitch'), yaw: $('sYaw')};
  outs = {lift_up: $('oUp'), lift_down: $('oDown'), pitch: $('oPitch'), yaw: $('oYaw')};

  for (const key of Object.keys(sliders)) {
    sliders[key].addEventListener('input', (event) => {
      if (!current_speeds) current_speeds = {};
      current_speeds[key] = Number(event.target.value);
      outs[key].textContent = formatSpeed(event.target.value, unitOf(key));
    });
  }
  bindHoldButtons();
  $('gotoTargetBtn').addEventListener('click', () => startGoto('target'));
  $('gotoBottomBtn').addEventListener('click', () => startGoto('bottom'));
  $('gotoStop').addEventListener('click', () => endGoto(true));

  const zoom = (delta) => {
    const current = last_state ? Number(last_state.zoom) : 1;
    send(zoomMessage(delta === 0 ? 1 : zoomTarget(current, delta)));
  };
  $('zIn').addEventListener('click', () => zoom(zoom_step));
  $('zOut').addEventListener('click', () => zoom(-zoom_step));
  $('zLvl').addEventListener('click', () => zoom(0));

  $('toggleGuide').addEventListener('click', () => {
    const guide = $('guide');
    guide.style.display = guide.style.display === 'none' ? '' : 'none';
  });

  $('openSettings').addEventListener('click', () => {
    openSettingsOverlay(current_settings || {}, (last_state && last_state.provisional) || []);
  });
  // 設定画面が保存できたときにスライダーを初期値から作り直す（spec §1）
  document.addEventListener('hve_settings_saved', (event) => {
    current_settings = event.detail;
    applySettings(event.detail);
  });

  // ヨーの原点を取り直す（原点を捨てて探し直す。ss が動かしている間に押しても拒否しない）
  $('yawRehome').addEventListener('click', () => send(yawRehomeMessage()));

  // 静止画は hve_video へ直接取りに行くので、カメラ部には `touch` で操作を知らせる
  $('snapBtn').addEventListener('click', () => {
    send(touchMessage());
    openSnapshot();
  });
  // 省電力の重ね表示を押したら操作に戻す（戻す操作はそのまま効く。DetailedDesign-power.md §6）
  $('bPower').addEventListener('click', () => send(touchMessage()));
  $('snapClose').addEventListener('click', closeSnapshot);
  bindSnapshotZoom();
  $('snapImage').addEventListener('load', () => {
    applySnapView();
    $('snapImage').style.visibility = 'visible';
    $('snapMsg').style.display = 'none';
  });
  $('snapImage').addEventListener('error', () => {
    $('snapImage').style.visibility = 'hidden';
    $('snapMsg').textContent = '静止画を取得できません';
    $('snapMsg').style.display = '';
  });

  const image = $('videoImage');
  // フレームが来た!: `ready` を付けて「映像がありません」を消す
  image.addEventListener('load', () => {
    image.classList.add('ready');
    $('nosig').classList.remove('show');
  });
  // 取れなかった!: `<img>` を見せず「映像がありません」を出す（取り直しは probeStream）
  image.addEventListener('error', () => {
    image.classList.remove('ready');
    $('nosig').classList.add('show');
  });

  // ページが隠れたとき（タブを切り替えた）と、ページを閉じたときに離す
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { endHold(); endGoto(false); }
  });
  addEventListener('pagehide', () => { endHold(); endGoto(false); });

  loadSettings();
  connect();
  setInterval(tick, ui_tick_ms);
}

if (typeof document !== 'undefined') initApp();

if (typeof module === 'object' && module !== null) {
  module.exports = {
    holdMessage, releaseMessage, zoomMessage, touchMessage, powerText, yawRehomeMessage, yawHomeText, yawLineText, yawText, busyText, zoomTarget, snapPanLimit, clampPan, speedFor, sliderSpec,
    formatSpeed, streamUrl, reasonText, ceilingText, standaloneCeilingText, heightText, holdBlocked, stateStale,
    topDetectText, ownerText, armText, armHomeText, buttonNoteText, liftUiText, liftLink, snapshotUrl, liftStateText,
    probeOutcome, liftGotoMessage, liftGotoSpeed, liftGotoFinished,
  };
}
