/* ============================================================
   操作画面（docs/plan/spec/Spec-ui.md）
   素の JavaScript。ビルド無し・外部の読み込み無し。ブラウザと Node の
   どちらでも読める書き方にして、DOM に触れない部分を Node の組み込みの
   試験（camera/web/tests/web.test.js）で確かめる。

   ここで守る 4 つ
   1. **押している間だけ動く。**押した瞬間に `hold`（昇降）か `look`（カメラの向き）を
      送り、`ui_hold_period_ms` ごとに送り続け、離したとき（`pointerup` / `pointercancel` /
      `lostpointercapture` / ページが隠れた / ページを閉じた）に `release`（昇降）か
      `release_look`（カメラの向き）を送る。
   2. **映像はブラウザ側で拡大しない。**ズームは `{"t":"zoom"}` を送るだけで、
      見えている倍率は `state.zoom`（camera/hve_camera/control.py が持つ）だけを使う
      （spec §1.5・protocol §2.1）。**静止画は別**で、表示中だけその端末のブラウザの中で
      拡大・移動する（CSS の transform。`{"t":"zoom"}` は送らない。spec §1.5.1）。
   3. **速度スライダーの位置は保存しない。**画面を開くたびに設定の初期値から
      始める（spec §1）。
   4. **ヨーの向きは `state.yaw_deg`（原点の前は null）をそのまま出し、
      原点はカメラモジュールが自分で取る（spec §1.4・yaw-home §4。WP-UI-07）。
      視点リセットは「視点リセット」で `view_reset` を送る（§1.4）。**
   ============================================================ */

/* --- 画面が使う値（names §5。仮値） --- */
const ui_hold_period_ms = 100;    // `hold` を送り続ける周期
const ui_state_timeout_ms = 1000; // `state` がこの時間届かないと「接続切れ」
const ui_tick_ms = 500;           // 画面が見直す周期
const video_probe_ms = 1500;      // 映像：配信が居るかを見直す周期（映像が来るまで・途絶えたあいだ「映像がありません」を出し続ける）
const video_probe_fail_count = 2; // 映像：確かめがこの回数続けて失敗したら「映像がありません」を出す（1 回では出さない）
const zoom_max = 4;               // デジタルズームの上限
const zoom_step = 0.5;            // 「＋」「−」の 1 段
const lift_gauge_full_mm = 845;   // 高さのゲージの満量（上端が未設定のあいだ）
const camera_base_default_mm = 2455; // 下端でのカメラの高さ（床から）。設定が取れないときの既定（ui-th §4）
const recent_fault_ms = 180000;   // 直近の異常を残す時間（th-system と同じ。約 3 分。ui-th §1.2）
const look_deadzone = 0.12;       // スティックの遊び（仮。実機で決める。ui-th §2）
const look_exp = 1.6;             // スティックの曲線の指数（仮。実機で決める。ui-th §2）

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

/** 送る `look` の JSON（2 軸の速さ [deg/s]。ui-th §2。`yaw_dps` は正が左、`pitch_dps` は正が上） */
function lookMessage(yawDps, pitchDps) {
  return {t: 'look', yaw_dps: Number(yawDps), pitch_dps: Number(pitchDps)};
}

/** 送る `release_look` の JSON（スティック・十字を離したとき。ui-th §2） */
function releaseLookMessage() {
  return {t: 'release_look'};
}

/** 送る `view_reset` の JSON（視点リセット。ui-th §3） */
function viewResetMessage() {
  return {t: 'view_reset'};
}

/**
 * スティックの曲線（ui-th §2）。倒した量 `x`（中心から半径に対する割合。-1〜1。半径を超えたら半径に丸める）を
 * `curve(x) = sign(x) × max(0, (|x| − look_deadzone) ÷ (1 − look_deadzone))^look_exp` に通す。
 * **遊びの内側では 0 になる**（中央付近で動かない）。
 */
function lookCurve(x) {
  const value = Number(x);
  if (!isFinite(value)) return 0;
  const clamped = Math.max(-1, Math.min(1, value));
  const magnitude = Math.abs(clamped);
  if (magnitude <= look_deadzone) return 0;
  return Math.sign(clamped) * Math.pow((magnitude - look_deadzone) / (1 - look_deadzone), look_exp);
}

/**
 * スティックの倒した量（`dx`・`dy` は中心から半径に対する割合。上は `dy` が負）から `look` の速さを出す。
 * `yaw_dps` は正が左なので `dx` を反転する（右に倒すと右へ回る）。
 * `pitch` は「ピッチの上下を逆にする」（端末ごと。spec §1.8）を画面で符号を返す
 * （カメラモジュールは知らない。ui-th §2）。
 */
function stickLook(dx, dy, yawSpeed, pitchSpeed, invert) {
  const yaw = Number(yawSpeed) * lookCurve(-Number(dx));
  let pitch = Number(pitchSpeed) * lookCurve(-Number(dy));
  if (invert) pitch = -pitch;
  return {yaw_dps: yaw, pitch_dps: pitch};
}

/**
 * 十字の 1 軸の速さ（押している 1 軸だけ、スライダーの値。もう一方は 0。ui-th §2）。
 * `yaw_dps` は正が左なので `yaw_left` が正。`pitch_dps` は正が上。
 */
function padLook(axis, yawSpeed, pitchSpeed, invert) {
  const inv = invert ? -1 : 1;
  if (axis === 'pitch_up') return {yaw_dps: 0, pitch_dps: Number(pitchSpeed) * inv};
  if (axis === 'pitch_down') return {yaw_dps: 0, pitch_dps: -Number(pitchSpeed) * inv};
  if (axis === 'yaw_left') return {yaw_dps: Number(yawSpeed), pitch_dps: 0};
  if (axis === 'yaw_right') return {yaw_dps: -Number(yawSpeed), pitch_dps: 0};
  return {yaw_dps: 0, pitch_dps: 0};
}

/** 端末ごとの設定（`localStorage`。ui-th §5）の読み取り。**読めないときは既定** */
const CAM_CONTROL_KEY = 'hve.camControl';
const PITCH_INVERT_KEY = 'hve.pitchInvert';

/** カメラの操作（`stick` ／ `pad`）。既定は `stick` */
function readCamControl(store) {
  try {
    const value = store && typeof store.getItem === 'function' ? store.getItem(CAM_CONTROL_KEY) : null;
    return value === 'pad' ? 'pad' : 'stick';
  } catch (error) {
    return 'stick';
  }
}

/** ピッチの上下を逆にするか。既定は逆にしない */
function readPitchInvert(store) {
  try {
    const value = store && typeof store.getItem === 'function' ? store.getItem(PITCH_INVERT_KEY) : null;
    return value === '1';
  } catch (error) {
    return false;
  }
}

/**
 * 床からの高さ（`camera_base_mm + height_mm`）。`height_ok` が偽なら `null`（「読めない」）。
 * 設定が取れないときは呼び出し側で `camera_base_default_mm`（2455）を渡す
 */
function floorHeightMm(baseMm, heightMm, heightOk) {
  if (heightOk === false) return null;
  if (heightMm === null || heightMm === undefined || !isFinite(Number(heightMm))) return null;
  return Number(baseMm) + Number(heightMm);
}

/**
 * 下端でのカメラの高さ（床から）`camera_base_mm`。取れなかったり有限でないときだけ既定（2455）。
 * **`0` は範囲（0〜5000）の内側の正しい値なので既定に化けさせない**（`Number(x) || 既定` は 0 を落とす）。
 */
function baseMm(settings) {
  const value = settings ? Number(settings.camera_base_mm) : NaN;
  return Number.isFinite(value) ? value : camera_base_default_mm;
}

/** 床からの目標（入力欄の値）→ 下端からの `target_mm`（`camera_base_mm` を引く。ui-th §4） */
function floorToTargetMm(floorMm, baseMm) {
  return Number(floorMm) - Number(baseMm);
}

/**
 * 上端でのカメラの高さ（床から）`camera_top_mm`。取れなかったり有限でないときだけ `null`
 * （`state` には載っていない。設定 `camera_top_mm` から取る。ui-th §4）。
 */
function topMm(settings) {
  const value = settings ? Number(settings.camera_top_mm) : NaN;
  return Number.isFinite(value) ? value : null;
}

/**
 * 高さのゲージの満量 [mm]（下端からの高さ）＝ `camera_top_mm − camera_base_mm`。
 * 上端が取れないときは従来の固定 845（`lift_gauge_full_mm`）。
 */
function gaugeFullMm(baseMm, topMm) {
  const top = Number(topMm);
  if (topMm === null || topMm === undefined || !Number.isFinite(top)) return lift_gauge_full_mm;
  const base = Number(baseMm);
  return top - (Number.isFinite(base) ? base : camera_base_default_mm);
}

/**
 * 目標の範囲（床から。`camera_base_mm` 〜 `camera_top_mm`）。
 * 上端が分からなければ `camera_base_mm + 845` を上限にする（昇降部の画面と同じ。ui-th §1.4）。
 */
function gotoRangeMm(baseMm, topMm) {
  const min = Number(baseMm);
  const top = Number(topMm);
  const max = topMm !== null && topMm !== undefined && Number.isFinite(top) && top > 0
    ? top : min + lift_gauge_full_mm;
  return {min, max};
}

/**
 * 「目標の高さへ」が押せるか（ui-th §1.4）。**入力欄の今の値で毎回計算する**（2026-12-04 の案モックアップで、
 * 直前の「下端へ」の目標で判定して下端で押せなかった不具合を直した）。
 * 入力欄は床からの mm。範囲は `camera_base_mm` 〜 `camera_top_mm`（上端が分からなければ下端 + 845）。
 * @returns {{can: boolean, why: string}}
 */
function gotoReady(state, stale, baseMm, topMm, inputValue, currentFloorMm, moving) {
  const s = state || {};
  const lift = s.lift || {};
  if (moving) return {can: false, why: '移動中です'};
  if (stale) return {can: false, why: 'カメラモジュールと切断'};
  if (lift.link !== 'ok') return {can: false, why: '昇降部と切断'};
  if (lift.owner === 'ui') return {can: false, why: '昇降部の画面が操作中'};
  if (lift.owner === 'button') return {can: false, why: '物理ボタンで操作中'};
  if (lift.height_ok === false) return {can: false, why: '高さが分かりません'};
  if (inputValue === '' || inputValue === null || inputValue === undefined || !isFinite(Number(inputValue))) {
    return {can: false, why: '目標を入れてください'};
  }
  const input = Number(inputValue);
  const range = gotoRangeMm(baseMm, topMm);
  if (input < range.min || (range.max !== null && input > range.max)) {
    return {can: false, why: range.max !== null ? `目標は ${Math.round(range.min)}〜${Math.round(range.max)} mm です` : `目標は ${Math.round(range.min)} mm 以上です`};
  }
  if (currentFloorMm !== null && currentFloorMm !== undefined && input === currentFloorMm) {
    return {can: false, why: 'すでに目標の高さです'};
  }
  const target = floorToTargetMm(input, baseMm);
  const height = Number(lift.height_mm);
  if (currentFloorMm !== null && isFinite(height)) {
    if (target > height) {
      const ceiling = s.ceiling || {};
      if (ceiling.ok === false) return {can: false, why: '天井が近いため上昇できません'};
    } else if (target < height && lift.bottom === true) {
      return {can: false, why: '下端です'};
    }
  }
  return {can: true, why: ''};
}

/** 「下端へ」が押せるか。**原点を取る前でも使える**（spec §1.7）。すでに下端なら押せない */
function gotoBottomWhy(state, stale, moving) {
  const s = state || {};
  const lift = s.lift || {};
  if (moving) return '移動中です';
  if (stale) return 'カメラモジュールと切断';
  if (lift.link !== 'ok') return '昇降部と切断';
  if (lift.owner === 'ui') return '昇降部の画面が操作中';
  if (lift.owner === 'button') return '物理ボタンで操作中';
  if (lift.bottom === true) return '下端です';
  return '';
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

/**
 * ヨーの原点取りの表示（`state.yaw_home`）。探している間・見つからないとき・センサが読めないときだけ出す。
 * 取れたあと（`DONE`）と古いアプリ（欄が無い）では何も出さない。
 * 視点リセット（`view_reset`）の間は `SEARCHING` 相当を出す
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
  // 等しい（1 倍では絵が枠にぴったり収まる）ときは 0。浮動小数点の誤差で 1e-14 程度のずれを残さない
  return {
    x: nw * fit * s > bw + 1e-9 ? (nw * fit * s - bw) / 2 : 0,
    y: nh * fit * s > bh + 1e-9 ? (nh * fit * s - bh) / 2 : 0,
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

/** 測った速さ（高さの下の小さい文字）。止まっている間・`speed_meas` が無い間は空（隠れる） */
function liftSpeedText(lift) {
  const value = lift || {};
  if (value.dir !== 'up' && value.dir !== 'down') return '';
  if (value.speed_meas === null || value.speed_meas === undefined) return '';
  const meas = Number(value.speed_meas);
  if (!isFinite(meas)) return '';
  return `測った速さ ${Math.round(meas)} mm/s`;
}

/** 天井までの距離（`#ceilGap`）。測れないときは `測れない` */
function ceilGapText(state, marginMm) {
  const ceiling = (state && state.ceiling) || {};
  const mm = ceiling.mm;
  if (mm === null || mm === undefined || !isFinite(Number(mm))) return {text: '測れない', warn: true};
  const gap = Number(mm);
  const margin = Number.isFinite(Number(marginMm)) ? Number(marginMm) : 500;
  return {text: `${Math.round(gap)} mm`, warn: gap <= margin};
}

/** 高さの表示は床からの値。`height_ok` が偽なら「読めない」（画面の `#height`） */
function heightDisplayText(baseMm, lift) {
  const value = floorHeightMm(baseMm, lift ? lift.height_mm : null, lift ? lift.height_ok : false);
  if (value === null) return '読めない';
  return `${Math.round(value)}<small>mm</small>`;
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

/** 高さの表示（下端から。`height_ok` が偽なら「読めない」。旧版の `heightText`。画面は床からの値 `heightDisplayText` を使う） */
function heightText(lift) {
  const value = lift || {};
  if (value.height_ok === false) return '高さ 読めない';
  if (value.height_mm === null || value.height_mm === undefined) return '高さ —';
  return `高さ ${Math.round(value.height_mm)} mm`;
}

/**
 * 状態の札（ui-th §1.2）。上から最初に当てはまったものを出す。無ければ `{text: '', tone: ''}`。
 * `ctx`: `{ownMoving, ownMode, selfPressing}` — `ownMoving` は自分の「目標の高さへ」「下端へ」が動いていること、
 * `ownMode` は `target` か `bottom`、`selfPressing` は自分の端末が昇降を押していること（`active_axis` が `lift_*`）。
 */
function statePillSpec(state, stale, ctx) {
  const s = state || {};
  const c = ctx || {};
  const lift = s.lift || {};
  if (stale) return {text: '状態不明', tone: 'warn'};
  if (c.ownMoving) return {text: c.ownMode === 'bottom' ? '下端へ移動中' : '目標の高さへ移動中', tone: 'go'};
  if (c.selfPressing) {
    if (lift.dir === 'up') return {text: '上昇中', tone: 'go'};
    if (lift.dir === 'down') return {text: '下降中', tone: 'go'};
  }
  const owner = lift.owner;
  if (owner === 'button') return {text: '物理ボタンで操作中', tone: ''};
  if (owner === 'ui') return {text: '昇降部の画面が操作中', tone: ''};
  if (owner === 'module') {
    const name = lift.owner_name;
    if (name !== undefined && name !== null && name !== OWN_MODULE_NAME) {
      const list = Array.isArray(s.modules) ? s.modules : [];
      const found = list.find((m) => m && m.name === name);
      const label = found && typeof found.busy_label === 'string' && found.busy_label !== '' ? found.busy_label : name;
      return {text: label, tone: ''};
    }
    if (!c.selfPressing) return {text: '別の端末が操作中', tone: ''};
  }
  if (s.view_reset && s.view_reset.status === 'MOVING') return {text: '視点を戻しています', tone: ''};
  if (s.power && s.power.mode === 'saving') return {text: '省電力中', tone: ''};
  return {text: '', tone: ''};
}

/**
 * 下段の異常（ui-th §1.2）。正常なら何も出さない（「正常」とは出さない）。
 * - 切断（`stale`）→ `em`「カメラモジュールと切断」
 * - 異常（最初に当てはまった 1 つ）→ `ab`（赤は「カメラモジュールと切断」の地だけ。spec §0.1）
 * - 直近の異常（異常が消えてから `recent_fault_ms` の間。ほかに異常が無ければ）→ `past`
 * - 上端の検知なし（`top_detect` が偽。上端が未設定のファーム・偽の昇降部）→ `blink`（黄で 1 Hz 点滅）
 */
/**
 * 下段（`#faultBox`）の組み立て。異常（黄の `ab`・`ab blink`）の頭に三角の注意の SVG を付ける
 * （モックアップの `WARN` と同じ形。昇降部の画面と同じ）。切断の赤（`em`）・直近の異常（`past`）には付けない。
 */
const FAULT_WARN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l10 18H2z"/><path d="M12 10v5"/><circle cx="12" cy="18" r=".6" fill="currentColor"/></svg>';

function faultBoxHtml(items) {
  return (items || []).map((item) => `<span class="al ${item.cls}">${item.cls.startsWith('ab') ? FAULT_WARN : ''}${item.text}</span>`).join('');
}

function faultItems(state, stale, recent) {
  const s = state || {};
  const lift = s.lift || {};
  const ceiling = s.ceiling || {};
  const items = [];
  let first = null;
  if (stale) {
    first = {cls: 'em', text: 'カメラモジュールと切断', key: 'ws'};
  } else if (lift.link === 'lost') {
    first = {cls: 'ab', text: '昇降部と切断', key: 'link'};
  } else if (s.reason === 'IO_LOST') {
    first = {cls: 'ab', text: 'Arduino 応答なし', key: 'io'};
  } else if (lift.reason === 'ARM_LINK' || s.reason === 'ARM_LINK') {
    first = {cls: 'ab', text: '測定機構と通信できない', key: 'arm_link'};
  } else if (ceiling.status === 'READ_ERROR') {
    first = {cls: 'ab', text: '天井の距離が測れない', key: 'ceiling'};
  } else if (s.yaw_home === 'FAILED') {
    first = {cls: 'ab', text: 'ヨーの原点が見つからない', key: 'yaw_failed'};
  } else if (s.yaw_home === 'NO_SENSOR') {
    first = {cls: 'ab', text: '原点のセンサが読めない', key: 'yaw_no_sensor'};
  }
  if (first) items.push(first);
  else if (recent) items.push({cls: 'past', text: `直近の異常：${recent.text} ${recent.atText}`, key: 'recent'});
  if (lift.top_detect !== true) items.push({cls: 'ab blink', text: '上端の検知なし', key: 'top'});
  return items;
}

/**
 * 直近の異常の状態遷移（純関数）。異常が消えた瞬間に「直近の異常」として記録し、`recent_fault_ms` を過ぎたら消す。
 * `prev`: `{current: null|{key, text}, recent: null|{text, atMs}}`。`current`: 今の異常（先頭の 1 つ。無ければ `null`）。
 */
function recentFaultStep(prev, current, nowMs) {
  let recent = prev && prev.recent ? prev.recent : null;
  if (prev && prev.current && !current) {
    recent = {text: prev.current.text, atMs: nowMs};
  }
  if (recent && nowMs - recent.atMs > recent_fault_ms) recent = null;
  return {current: current || null, recent};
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
/* 端末ごとの設定（`localStorage`。ui-th §5） */
let cam_control = 'stick';  // `stick` ／ `pad`
let pitch_invert = false;   // ピッチの上下を逆にするか
/* スティック・十字の `look`（ui-th §2） */
let look_timer = null;
let look_value = null;      // 送り続ける `{yaw_dps, pitch_dps}`
let look_touching = false;  // スティック・十字に触れているか
let look_pad_axis = null;   // 十字の押している軸（送る前に都度計算するため）
/* 視点リセットの「原点を取り直しました」の 3 秒（ui-th §3） */
let vr_was_moving = false;
let vr_home_until = 0;

const $ = (id) => document.getElementById(id);

function nowMs() {
  return performance.now();
}

/* --- 固定論理キャンバスを画面いっぱいまで等倍で拡大（ui-th §1.1） --- */

/** 向きは `innerWidth < innerHeight` で縦長（`portrait` クラスで切り替え） */
function applyFit() {
  const app = $('app');
  const stage = $('stage');
  if (!app || !stage) return;
  const portrait = window.innerWidth < window.innerHeight;
  app.classList.toggle('portrait', portrait);
  const W = portrait ? 960 : 1280;
  const H = portrait ? 1280 : 720;
  const k = Math.min(stage.clientWidth / W, stage.clientHeight / H);
  app.style.transform = `scale(${k})`;
}

/** ポインタの座標を論理 px に直すための拡大率 `k`（モックアップの `move()` と同じ） */
function stageScale() {
  const app = $('app');
  if (!app) return 1;
  const width = app.getBoundingClientRect().width;
  return (width || app.offsetWidth) / (app.offsetWidth || 1);
}

/* --- 押せないボタンの理由の吹き出し（ボタンのすぐ上。モックアップの `showWhy` と同じ形） --- */

let whyEl = null;
let whyTimer = null;

function showWhy(button) {
  const why = button && button.dataset ? button.dataset.why : null;
  if (!why || !button) return;
  const app = $('app');
  if (whyEl) whyEl.remove();
  whyEl = document.createElement('div');
  whyEl.className = 'why';
  whyEl.textContent = `押せません　${why}`;
  app.appendChild(whyEl);
  const k = stageScale();
  const aRect = app.getBoundingClientRect();
  const bRect = button.getBoundingClientRect();
  whyEl.style.left = `${(bRect.left - aRect.left) / k}px`;
  whyEl.style.top = `${(bRect.top - aRect.top) / k - whyEl.offsetHeight - 14}px`;
  if (whyTimer) clearTimeout(whyTimer);
  whyTimer = setTimeout(() => { if (whyEl) whyEl.remove(); whyEl = null; }, 2500);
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

/* 設定画面の取り直しの結果を覚えるだけ（速度スライダーの今の位置は初期値へ戻さない） */
function storeSettings(settings) {
  current_settings = settings;
}
function loadSettings() {
  fetch('/api/settings')
    .then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
    .then((body) => {
      current_settings = body.settings;
      applySettings(body.settings);
      if (typeof onSettingsLoaded === 'function') onSettingsLoaded(body.settings, true);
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

/* --- `look`（スティック・十字。ui-th §2） --- */

function sendLook() {
  if (!look_value) return;
  if (look_pad_axis) {
    look_value = padLook(look_pad_axis, speedFor('yaw_left', current_speeds || {}), speedFor('pitch_up', current_speeds || {}), pitch_invert);
  }
  send(lookMessage(look_value.yaw_dps, look_value.pitch_dps));
}

/** スティック・十字を押した。`look` を送り続ける（昇降の `hold` とは別に持つ） */
function startLook(value) {
  look_value = value;
  look_touching = true;
  sendLook();
  if (look_timer === null) look_timer = setInterval(sendLook, ui_hold_period_ms);
}

/** スティック・十字を離した。`release_look` を 1 回送る（来なくても `hold_timeout_ms` で止まる） */
function endLook() {
  if (look_timer !== null) {
    clearInterval(look_timer);
    look_timer = null;
  }
  look_pad_axis = null;
  if (!look_touching) return;
  look_touching = false;
  look_value = {yaw_dps: 0, pitch_dps: 0};
  send(releaseLookMessage());
}

/* --- スティック（無段階。ui-th §2。モックアップの `move()` と同じ形） --- */

/* --- スティック（無段階。ui-th §2。モックアップの `move()` と同じ形） --- */

/** 端末ごとのカメラの操作でスティック・十字を切り替える（`#app` の `ctl-stick` クラス） */
function applyCtlClass() {
  const app = $('app');
  if (!app) return;
  app.classList.toggle('ctl-stick', cam_control !== 'pad');
  if (typeof syncCtlInputs === 'function') syncCtlInputs();
}

/** 設定の「カメラの操作」区分から変えたとき（すぐ効く。localStorage へ保存する） */
function setCamControl(value) {
  cam_control = value === 'pad' ? 'pad' : 'stick';
  try { window.localStorage.setItem(CAM_CONTROL_KEY, cam_control); } catch (error) { /* 保存できないときは既定で動く */ }
  applyCtlClass();
}

/** 設定の「カメラの操作」区分から変えたとき（すぐ効く。localStorage へ保存する） */
function setPitchInvert(value) {
  pitch_invert = value === true;
  try { window.localStorage.setItem(PITCH_INVERT_KEY, pitch_invert ? '1' : '0'); } catch (error) { /* 保存できないときは既定で動く */ }
}

function bindStick() {
  const st = $('stick');
  const knob = $('knob');
  if (!st || !knob) return;
  const move = (event) => {
    const rect = st.getBoundingClientRect();
    const k = rect.width / (st.offsetWidth || 1);
    let dx = (event.clientX - (rect.left + rect.width / 2)) / k;
    let dy = (event.clientY - (rect.top + rect.height / 2)) / k;
    const R = st.offsetWidth * 0.31;
    const d = Math.hypot(dx, dy);
    if (d > R) { dx *= R / d; dy *= R / d; }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    const value = stickLook(dx / R, dy / R, speedFor('yaw_left', current_speeds || {}), speedFor('pitch_up', current_speeds || {}), pitch_invert);
    startLook(value);
    $('stickVal').textContent = `ヨー ${value.yaw_dps.toFixed(1)} °/s　ピッチ ${value.pitch_dps.toFixed(1)} °/s`;
  };
  const end = () => {
    st.classList.remove('on');
    knob.style.transform = '';
    $('stickVal').textContent = 'ヨー 0.0 °/s　ピッチ 0.0 °/s';
    endLook();
  };
  st.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    if (st.classList.contains('dis')) { showWhy(st); return; }
    try { if (st.setPointerCapture) st.setPointerCapture(event.pointerId); } catch (e) { /* 合成のイベントには無い */ }
    st.classList.add('on');
    move(event);
  });
  st.addEventListener('pointermove', (event) => { if (st.classList.contains('on')) move(event); });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((name) => st.addEventListener(name, end));
}

/* --- 目標の高さへ・下端へ（spec §1.7。WP-CAM-17） --- */

function makeGotoId() {
  const buf = new Uint8Array(4);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(buf);
  else for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(Math.random() * 256);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 送る `lift_goto` を 1 回作る。速さは現在のスライダーから都度取る（動いている間に変えたら替わる）
 * 入力欄は床からの mm なので `camera_base_mm` を引いて `target_mm` にする（ui-th §4） */
function sendGoto() {
  if (!goto_id) return;
  const heights = last_state && last_state.lift ? last_state.lift.height_mm : null;
  const base = baseMm(current_settings);
  const input = $('gotoTarget');
  const raw = input && input.value !== '' ? Number(input.value) : null;
  const target = goto_mode === 'target' && raw !== null ? floorToTargetMm(raw, base) : raw;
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
    // 十字（ピッチ・ヨー）は昇降の `hold` ではなく `look` を送る（ui-th §2）
    const isPad = axis === 'pitch_up' || axis === 'pitch_down' || axis === 'yaw_left' || axis === 'yaw_right';
    button.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      if (button.classList.contains('dis')) { showWhy(button); return; }
      try { if (button.setPointerCapture) button.setPointerCapture(event.pointerId); } catch (e) { /* 合成のイベントには無い */ }
      button.classList.add('on');
      if (isPad) {
        look_pad_axis = axis;
        startLook(padLook(axis, speedFor('yaw_left', current_speeds || {}), speedFor('pitch_up', current_speeds || {}), pitch_invert));
      } else {
        startHold(axis);
      }
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((name) => {
      button.addEventListener(name, () => {
        button.classList.remove('on');
        if (isPad) endLook();
        else endHold();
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
    try { if (box.setPointerCapture) box.setPointerCapture(event.pointerId); } catch (e) { /* 合成のイベントには無い */ }
  });
  box.addEventListener('pointermove', (event) => {
    if (!snap_drag || snap_drag.id !== event.pointerId) return;
    // ポインタの座標（画面 px）を拡大率 k で割って論理 px に直す（スティックの `move()` と同じ。ui-th §1.1）
    const k = stageScale();
    snap_x += (event.clientX - snap_drag.x) / k;
    snap_y += (event.clientY - snap_drag.y) / k;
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
  const msg = $('snapMsg');
  msg.textContent = '取得中…';
  msg.classList.add('show');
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

/**
 * 映像を `<img>` に取り付ける。
 * **フレームが来るまで `<img>` を見せない**（壊れた画像のアイコンと `alt` の文字が
 * 左に出て OSD に重なる。spec Spec-ui.md §1・§4 の「映像がありません」）。
 */
function attachStream() {
  const image = $('videoImage');
  image.style.visibility = 'hidden';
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
    if (image.style.visibility !== 'visible') {
      attachStream(); // 配信が居るのに映像が無い: 取り直す（次の見直しも attachStream が入れる）
      return;
    }
  } else if (outcome.hide) {
    image.style.visibility = 'hidden';
    $('nosig').classList.add('show');
  }
  scheduleProbe();
}

/* --- ヘッダ（状態の札・下段の異常。ui-th §1.2） --- */

let fault_state = {current: null, recent: null};

/** 時刻（ms 数値）を `hh:mm:ss` にする（直近の異常の時刻） */
function clockText(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function renderHeader(state, stale) {
  const app = $('app');
  const lift = state.lift || {};
  const ownMoving = goto_id !== null;
  const selfPressing = state.active_axis === 'lift_up' || state.active_axis === 'lift_down';
  const pill = statePillSpec(state, stale, {ownMoving, ownMode: goto_mode, selfPressing});
  const pillEl = $('statePill');
  pillEl.textContent = pill.text;
  pillEl.dataset.tone = pill.tone;

  // 下段: 異常のときだけ出す（平常は空）。直近の異常は異常が消えた瞬間に記録する
  const items = faultItems(state, stale, null);
  const current = items.find((item) => item.cls === 'em' || item.cls === 'ab') || null;
  fault_state = recentFaultStep(fault_state, current, Date.now());
  const recent = fault_state.recent && !current ? {text: fault_state.recent.text, atText: clockText(fault_state.recent.atMs)} : null;
  const shown = faultItems(state, stale, recent);
  $('faultBox').innerHTML = faultBoxHtml(shown);

  $('screenName').textContent = $('scSet').classList.contains('show') ? '設定' : 'カメラ';
  app.classList.toggle('dev', state.fake === true);
  app.classList.toggle('auto', ownMoving);

  // 昇降部の画面へのリンク（IP が無ければ押せない）
  const link = liftLink(lift.lift_ip);
  const liftLinkEl = $('liftLink');
  liftLinkEl.classList.toggle('dis', !link);
  liftLinkEl.dataset.why = link ? '' : '昇降部と切断';
  if (!link && !liftLinkEl.dataset.why) liftLinkEl.dataset.why = '昇降部と切断';
}

/* --- 「停止する │ 目標の高さへ」のトグル（ui-th §1.4） --- */

function renderGotoToggle(state, stale) {
  const lift = state.lift || {};
  const base = baseMm(current_settings);
  const top = topMm(current_settings);
  const moving = goto_id !== null;
  const inputEl = $('gotoTarget');
  const floorNow = floorHeightMm(base, lift.height_mm, lift.height_ok);
  const ready = gotoReady(state, stale, base, top, inputEl ? inputEl.value : '', floorNow, moving);
  const stopBtn = $('gotoStop');
  stopBtn.classList.toggle('can', moving);
  stopBtn.classList.toggle('dis', !moving);
  stopBtn.dataset.why = moving ? '' : '止めるものがありません';
  const goBtn = $('gotoGo');
  goBtn.classList.toggle('can', ready.can);
  goBtn.classList.toggle('next', ready.can);
  goBtn.classList.toggle('dis', !ready.can);
  goBtn.dataset.why = ready.why;
  const bottomBtn = $('gotoBottom');
  const bottomWhy = gotoBottomWhy(state, stale, moving);
  bottomBtn.classList.toggle('dis', bottomWhy !== '');
  bottomBtn.dataset.why = bottomWhy;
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
  const stale = stateStale(last_state_at_ms, nowMs(), ui_state_timeout_ms);

  /* ヘッダ（状態の札・下段の異常・画面名称・偽物の帯） */
  if (typeof renderHeader === 'function') renderHeader(state, stale);

  /* 高さ（床から）と天井まで */
  const base = baseMm(current_settings);
  $('height').innerHTML = heightDisplayText(base, lift);
  const marginValue = current_settings ? Number(current_settings.ceiling_margin_mm) : NaN;
  // 有限でないときだけ既定（0 を落とす `|| 500` はしない）
  const gap = ceilGapText(state, Number.isFinite(marginValue) ? marginValue : 500);
  const ceilGap = $('ceilGap');
  ceilGap.className = `sub${gap.warn ? ' warn' : ''}`;
  ceilGap.innerHTML = `天井まで <b>${gap.text}</b>`;
  $('liftSpeed').textContent = liftSpeedText(lift);

  /* 映像の OSD */
  $('osdP').textContent = `ピッチ ${Number(state.pitch_deg).toFixed(1)}°`;
  $('osdY').textContent = `ヨー ${yawText(state.yaw_deg)}`;
  $('osdZ').textContent = `${Number(state.zoom).toFixed(1)}×`;
  const yawHomeLine = [yawHomeText(state.yaw_home), yawLineText(state.yaw_line, state.yaw_line_raw)].filter(Boolean).join(' ');
  // 視点リセットで「原点を取り直しました」を 3 秒（この画面が `MOVING` を見ていたときだけ。ui-th §3）
  const vr = state.view_reset || null;
  if (vr && vr.status === 'MOVING') vr_was_moving = true;
  if (vr && vr.status === 'DONE' && vr.rehomed === true && vr_was_moving) {
    vr_home_until = nowMs() + 3000;
    vr_was_moving = false;
  }
  if (!vr || vr.status === 'DONE' || vr.status === 'CANCELLED' || vr.status === 'FAILED') vr_was_moving = false;
  // DONE で rehomed の 3 秒間は「原点を取り直しました」を出す（原点取りの表示より優先。ui-th §3）
  const homeText = nowMs() < vr_home_until ? '原点を取り直しました' : yawHomeLine;
  const osdHome = $('osdHome');
  osdHome.style.display = homeText ? '' : 'none';
  osdHome.textContent = homeText || '';
  $('padC').textContent = `↕ ${Math.round(Number(state.pitch_deg))}°`;

  /* 省電力の重ね表示 */
  const power = powerText(state.power);
  $('powerCover').classList.toggle('show', power !== null);

  /* 設定の「端末と接続」区分の値は state から常に新しい値で出す（renderHeader と一緒に呼ばれる） */
  if (typeof updateConnPane === 'function') updateConnPane(state);

  // 目標の高さへ・下端への着き／着かなかったは `state.lift_goto` から出す
  if (state.lift_goto && state.lift_goto.id === goto_id) goto_seen = true;
  if (goto_id && goto_seen && liftGotoFinished(state.lift_goto, goto_id)) endGoto(false);

  let reason = reasonText(state.reason);
  const lg = state.lift_goto;
  const lgText = lg && lg.status === 'ARRIVED' ? reasonText('ARRIVED') : null;
  const lgPreText = lg && lg.status === 'NOT_ARRIVED' ? reasonText(lg.reason) : null;
  // 着き／取って代わられたは `state.lift_goto` から出す。ただし止めた理由（state.reason）が
  // それとは違う新しい理由（たとえば ARM_LINK）に変わっていたら、そちらを出す
  const gotoReasons = ['ARRIVED', 'BOTTOM', 'CMD_STOP', 'NONE', null, undefined];
  if ((lgText || lgPreText) && gotoReasons.includes(state.reason)) reason = lgText || lgPreText;
  const band = $('band');
  if (reason) {
    band.className = `band show${reason.cls === 'ng' ? ' ng' : reason.cls === 'ok' ? ' ok' : ''}`;
    band.textContent = reason.text;
  } else {
    band.className = 'band';
  }

  /* 「停止する │ 目標の高さへ」のトグルは専用の描画で毎回計算する（入力欄の今の値で判定） */
  if (typeof renderGotoToggle === 'function') renderGotoToggle(state, stale);

  /* 上昇・下降のボタンの薄くする判定 */
  const upBlocked = holdBlocked(state, 'lift_up');
  const downBlocked = holdBlocked(state, 'lift_down');
  const upBtn = document.querySelector('button[data-axis=lift_up]');
  const downBtn = document.querySelector('button[data-axis=lift_down]');
  if (upBtn) {
    upBtn.classList.toggle('dis', upBlocked);
    upBtn.dataset.why = upBlocked ? (lift.link !== 'ok' ? '昇降部と切断' : '天井が近いため上昇できません') : '';
  }
  if (downBtn) {
    downBtn.classList.toggle('dis', downBlocked);
    downBtn.dataset.why = downBlocked ? '下端です' : '';
  }

  /* 十字・スティックの無効化（カメラモジュールと切断・Arduino 応答なし） */
  const camBlocked = stale || state.reason === 'IO_LOST';
  const camWhy = stale ? 'カメラモジュールと切断' : 'Arduino 応答なし';
  document.querySelectorAll('#pad .hold').forEach((button) => {
    button.classList.toggle('dis', camBlocked);
    button.dataset.why = camBlocked ? camWhy : '';
  });
  const stickEl = $('stick');
  stickEl.classList.toggle('dis', camBlocked);
  stickEl.dataset.why = camBlocked ? camWhy : '';
  const vrBtn = $('viewReset');
  vrBtn.classList.toggle('dis', camBlocked);
  vrBtn.dataset.why = camBlocked ? camWhy : '';

  // 高さのゲージ。満量は設定の `camera_top_mm − camera_base_mm`（取れなければ 845）
  const full = gaugeFullMm(baseMm(current_settings), topMm(current_settings));
  const height = lift.height_ok === false ? 0 : Number(lift.height_mm) || 0;
  const gauge = $('gauge');
  gauge.querySelector('.fill').style.height = `${Math.min(100, Math.max(0, (height / full) * 100))}%`;
  const ceilEl = gauge.querySelector('.ceil');
  const ceiling = state.ceiling || {};
  if (isFinite(Number(ceiling.mm)) && ceiling.mm !== null) {
    const margin = current_settings ? Number(current_settings.ceiling_margin_mm) || 500 : 500;
    const pos = (height + Number(ceiling.mm) - margin) / full * 100;
    ceilEl.style.display = '';
    ceilEl.style.bottom = `${Math.min(100, Math.max(0, pos))}%`;
  } else {
    ceilEl.style.display = 'none';
  }

  // 倍率は `state.zoom` からだけ取る（画面が覚えない。spec §1.5）
  $('zLvl').textContent = `${Number(state.zoom).toFixed(1)}×`;
}

/** `ui_tick_ms` ごとに見直す。「接続切れ」と再接続だけ */
function tick() {
  const stale = stateStale(last_state_at_ms, nowMs(), ui_state_timeout_ms);
  const pill = $('statePill');
  if (stale && pill && typeof renderHeader === 'function' && last_state) renderHeader(last_state, true);
  if (current_settings === null) loadSettings();
  if (!socket) connect();
}

/* --- 組み立て --- */

function initApp() {
  sliders = {lift_up: $('sUp'), lift_down: $('sDown'), pitch: $('sPitch'), yaw: $('sYaw')};
  outs = {lift_up: $('oUp'), lift_down: $('oDown'), pitch: $('oPitch'), yaw: $('oYaw')};

  /* 固定論理キャンバスの拡大（向きは画面の縦横で選ぶ。resize で計り直す） */
  applyFit();
  addEventListener('resize', applyFit);

  /* 端末ごとの設定（`localStorage`。ui-th §5）。読めないときは既定 */
  try {
    cam_control = readCamControl(window.localStorage);
    pitch_invert = readPitchInvert(window.localStorage);
  } catch (error) {
    cam_control = 'stick';
    pitch_invert = false;
  }
  if (typeof applyCtlClass === 'function') applyCtlClass();

  for (const key of Object.keys(sliders)) {
    sliders[key].addEventListener('input', (event) => {
      if (!current_speeds) current_speeds = {};
      current_speeds[key] = Number(event.target.value);
      outs[key].textContent = formatSpeed(event.target.value, unitOf(key));
    });
  }
  /* 入力欄の今の値で「目標の高さへ」の押せるかを毎回計算する（ui-th §1.4） */
  $('gotoTarget').addEventListener('input', () => { if (last_state) render(); });
  bindHoldButtons();
  bindStick();
  $('gotoGo').addEventListener('click', () => {
    if ($('gotoGo').classList.contains('dis')) { showWhy($('gotoGo')); return; }
    startGoto('target');
  });
  $('gotoBottom').addEventListener('click', () => {
    if ($('gotoBottom').classList.contains('dis')) { showWhy($('gotoBottom')); return; }
    startGoto('bottom');
  });
  $('gotoStop').addEventListener('click', () => {
    if ($('gotoStop').classList.contains('dis')) { showWhy($('gotoStop')); return; }
    endGoto(true);
  });

  const zoom = (delta) => {
    const current = last_state ? Number(last_state.zoom) : 1;
    send(zoomMessage(delta === 0 ? 1 : zoomTarget(current, delta)));
  };
  $('zIn').addEventListener('click', () => zoom(zoom_step));
  $('zOut').addEventListener('click', () => zoom(-zoom_step));
  $('zLvl').addEventListener('click', () => zoom(0));

  $('guideBtn').addEventListener('click', () => {
    const guide = $('guide');
    guide.style.display = guide.style.display === 'none' ? '' : 'none';
    $('guideBtn').classList.toggle('on', guide.style.display !== 'none');
  });

  /* 画面の切り替え（設定は重ねる窓ではなく画面。spec §0.1） */
  $('openSettings').addEventListener('click', () => {
    if (typeof showSettingsScreen === 'function') showSettingsScreen();
    $('scMain').classList.remove('show');
    $('scSet').classList.add('show');
    $('screenName').textContent = '設定';
  });
  $('setBack').addEventListener('click', () => {
    $('scSet').classList.remove('show');
    $('scMain').classList.add('show');
    $('screenName').textContent = 'カメラ';
  });
  /* 設定画面が保存できたときにスライダーを初期値から作り直す（spec §1） */
  document.addEventListener('hve_settings_saved', (event) => {
    current_settings = event.detail;
    applySettings(event.detail);
  });

  /* 昇降部の画面を新しいタブで開く。IP が分からなければ押せない */
  $('liftLink').addEventListener('click', () => {
    const link = last_state && last_state.lift ? liftLink(last_state.lift.lift_ip) : null;
    if (!link) { showWhy($('liftLink')); return; }
    window.open(link.href, '_blank', 'noopener');
  });

  /* 視点リセット（倍率 1 倍・ピッチ水平・ヨーを前へ戻し、原点も取り直す。ui-th §3）。
     画面から送る。`yaw_rehome` は画面からは送らない（受け付けは残す）。 */
  $('viewReset').addEventListener('click', () => {
    if ($('viewReset').classList.contains('dis')) { showWhy($('viewReset')); return; }
    vr_was_moving = false;
    vr_home_until = 0;
    send(viewResetMessage());
  });

  // 静止画は hve_video へ直接取りに行くので、カメラ部には `touch` で操作を知らせる
  $('snapBtn').addEventListener('click', () => {
    send(touchMessage());
    openSnapshot();
  });
  // 省電力の重ね表示を押したら操作に戻す（戻す操作はそのまま効く。DetailedDesign-power.md §6）
  $('powerCover').addEventListener('click', () => send(touchMessage()));
  $('snapClose').addEventListener('click', closeSnapshot);
  bindSnapshotZoom();
  $('snapImage').addEventListener('load', () => {
    applySnapView();
    $('snapImage').style.visibility = 'visible';
    $('snapMsg').classList.remove('show');
  });
  $('snapImage').addEventListener('error', () => {
    $('snapImage').style.visibility = 'hidden';
    $('snapMsg').textContent = '静止画を取得できません';
    $('snapMsg').classList.add('show');
  });

  const image = $('videoImage');
  // フレームが来た!: 映像を見せて「映像がありません」を消す
  image.addEventListener('load', () => {
    image.style.visibility = 'visible';
    $('nosig').classList.remove('show');
  });
  // 取れなかった!: `<img>` を見せず「映像がありません」を出す（取り直しは probeStream）
  image.addEventListener('error', () => {
    image.style.visibility = 'hidden';
    $('nosig').classList.add('show');
  });

  // ページが隠れたとき（タブを切り替えた）と、ページを閉じたときに離す
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { endHold(); endGoto(false); endLook(); }
  });
  addEventListener('pagehide', () => { endHold(); endGoto(false); endLook(); });

  loadSettings();
  connect();
  setInterval(tick, ui_tick_ms);
}

if (typeof document !== 'undefined') initApp();

if (typeof module === 'object' && module !== null) {
  module.exports = {
    holdMessage, releaseMessage, lookMessage, releaseLookMessage, viewResetMessage, lookCurve, stickLook, padLook, readCamControl, readPitchInvert,
    floorHeightMm, floorToTargetMm, gotoRangeMm, zoomMessage, touchMessage, powerText, yawHomeText, yawLineText, yawText, busyText, zoomTarget, snapPanLimit, clampPan, speedFor, sliderSpec,
    formatSpeed, streamUrl, reasonText, ceilingText, standaloneCeilingText, heightText, holdBlocked, stateStale,
    ceilGapText, heightDisplayText, liftSpeedText, baseMm, statePillSpec, faultItems, faultBoxHtml, recentFaultStep, clockText, gotoReady, gotoBottomWhy,
    topDetectText, ownerText, buttonNoteText, liftUiText, liftLink, snapshotUrl, liftStateText,
    probeOutcome, liftGotoMessage, liftGotoSpeed, liftGotoFinished, lift_gauge_full_mm, topMm, gaugeFullMm, storeSettings,
  };
}
