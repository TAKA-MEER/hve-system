/* ============================================================
   昇降部の画面（docs/plan/detailed/DetailedDesign-ui-th.md §1）
   カメラモジュールの画面から映像・ヨー・ピッチ・ズームを除いたもの（spec Spec-ui §0.2）。
   配置と見た目は index.html / style.css（モックアップの見た目が正）。ここは動きだけ。
   ビルドなし・外部の読み込みなし。DOM に触れない部分を Node の試験で確かめる。
   ここで守る 3 つは従来どおり（押している間だけ動く・press は押し始めで 1・スライダーは不保存）。
   ============================================================ */

/* --- 画面が使う値（DetailedDesign-names.md §5.2。仮値） --- */
const ui_hold_period_ms = 100;
const ui_state_timeout_ms = 1000;
const ui_tick_ms = 500;
const ui_goto_grace_ms = 1000;
const recent_fault_ms = 180000;   // 直近の異常を残す時間（th-system と同じ。DetailedDesign-ui-th.md §7）
const lift_gauge_full_mm = 845;   // 高さのゲージの満量（モックアップの GAUGE_FULL）
const CAMERA_BASE_MM_DEFAULT = 2455; // 下端でのカメラの高さの既定（昇降部が返さないとき・取れないときの表示）
const CAMERA_BASE_MM_MIN = 0;
const CAMERA_BASE_MM_MAX = 5000;
const CAMERA_TOP_MM_DEFAULT = 3300;  // 上端でのカメラの高さ〈床から〉の既定（spec Spec-ui §2.5。WP-LIFT-27）
const CAMERA_TOP_MM_MIN = 0;
const CAMERA_TOP_MM_MAX = 6000;
const TOP_DIFF_MIN_MM = 100;         // 上端は下端よりこの差以上高いこと [mm]

const SETTING_AXES = [
  {key: 'lift_up', name: '上昇', unit: 'mm/s', abs_low: 0, abs_high: 255, step: 1},
  {key: 'lift_down', name: '下降', unit: 'mm/s', abs_low: 0, abs_high: 255, step: 1},
];
const SETTING_MOTOR = {key: 'motor_max_pct', name: 'モータへの出力の上限', unit: '%', abs_low: 10, abs_high: 100, step: 1};
const MOTOR_NOTE = 'モータの定格電圧 ÷ 電源電圧（12 V のモータを 24 V で回すなら 50）';
const SETTING_CEILING = {key: 'ceiling_standalone', name: '単体の操作でも天井で止める', note: '（昇降部の画面・物理ボタンでも、通信できていれば天井で止める）'};
const SETTING_CEILING_MARGIN = {key: 'ceiling_margin_mm', name: '天井の閾値', unit: 'mm', abs_low: 150, abs_high: 3000, step: 1, default: 500};
const CEILING_MARGIN_NOTE = '上部モジュールの距離計から天井までこの距離以下なら上昇しない（既定 500）';
const SETTING_CAMERA_BASE = {key: 'camera_base_mm', name: '下端でのカメラの高さ（床から）', unit: 'mm', abs_low: CAMERA_BASE_MM_MIN, abs_high: CAMERA_BASE_MM_MAX, step: 1, default: CAMERA_BASE_MM_DEFAULT};
const SETTING_CAMERA_TOP = {key: 'camera_top_mm', name: '上端でのカメラの高さ（床から）', unit: 'mm', abs_low: CAMERA_TOP_MM_MIN, abs_high: CAMERA_TOP_MM_MAX, step: 1, default: CAMERA_TOP_MM_DEFAULT};
const TOP_WARNING_TEXT = '機械の上端より手前の値にする';

const REASON_TEXT = {
  CEILING_NEAR: ['ng', '天井が近いため上昇できません'],
  CEILING_STALE: ['ng', '天井の値が届かないため上昇できません'],
  HEIGHT_UNKNOWN: ['ng', '高さが分からないため上昇できません。一度下端まで下げてください'],
  TOP: ['warn', '上端に達しました'],
  BOTTOM: ['warn', '下端です'],
  MAX_RUN: ['warn', '同じ方向へ動き続けた時間が上限を超えたため停止しました。反対方向へは動かせます'],
  ENCODER_STALL: ['warn', 'エンコーダが回らないため停止しました。反対方向へは動かせます'],
  CMD_TIMEOUT: ['warn', '操作が途絶えたため停止しました'],
  OWNER_GONE: ['warn', '操作していた画面が閉じられたため停止しました'],
  ARM_LINK: ['ng', '測定機構と通信できないため停止しています（腕を確かめて、確認に答えてください）'],
  ARRIVED: ['ok', '着きました'],
  TARGET_RANGE: ['warn', '目標の高さが範囲の外のため動けません'],
  PREEMPTED: ['warn', '別の操作に取って代わられたため止まりました'],
};

const STANDALONE_OFF_TEXT = {
  SETTING_OFF: '天井: 使わない（設定が切）',
  NO_SOURCE: '天井: 使わない（通信なし）',
};

/* --- DOM に触れない部分 --- */

function holdMessage(press, dir, speed) {
  return {t: 'hold', press: Number(press), dir: dir, speed: Number(speed)};
}
function releaseMessage(press) {
  return {t: 'release', press: Number(press)};
}
function gotoMessage(press, target_mm, speed) {
  return {t: 'goto', press: Number(press), target_mm: Number(target_mm), speed: Number(speed)};
}
function gotoSpeed(target_mm, height_mm, speeds) {
  const up = target_mm >= height_mm;
  const value = Number(up ? speeds.up : speeds.down);
  return isFinite(value) ? value : 0;
}
function gotoFinished(state, press, target_mm) {
  const g = state && state.goto;
  if (!g) return false;
  return Number(g.press) === Number(press) && Number(g.target_mm) === Number(target_mm) && g.status !== 'MOVING';
}
function bottomFinished(state, started_at_ms, now_ms, stop_streak, grace_ms) {
  let streak = Number(stop_streak) || 0;
  if (!state) return {finished: false, streak};
  if (state.bottom === true) return {finished: true, streak};
  if (now_ms - started_at_ms < Number(grace_ms)) return {finished: false, streak};
  if (state.owner !== 'ui') return {finished: true, streak};
  streak = state.dir === 'stop' ? streak + 1 : 0;
  return {finished: streak >= 2, streak};
}
function isNewPress(prevDir, newDir) {
  if (newDir !== 'up' && newDir !== 'down') return false;
  return prevDir !== newDir;
}
function sliderSpec(setting, step) {
  const values = setting || {};
  return {min: Number(values.min), max: Number(values.max), step: Number(step), value: Number(values.init)};
}
function formatSpeed(value) {
  return `${Math.round(Number(value))} mm/s`;
}
function reasonText(reason) {
  if (!reason || reason === 'NONE' || reason === 'CMD_STOP') return null;
  const known = REASON_TEXT[reason];
  if (known) return {cls: known[0], text: known[1]};
  return {cls: 'warn', text: `止まりました（理由が分かりません: ${reason}）`};
}
const WARN_REASON_TEXT = {
  no_reply: '機体のスピーカーから返事がありません',
  muted: '機体の画面で音が切られています',
  preempted: 'ほかの音を鳴らしています',
  no_audio: '機体で音を出せません',
  not_playing: '鳴っていません',
};
// 警告の音（WP-LIFT-25。-warn.md §6 改定）。audible: no のときだけ文を出す
function warnText(warn) {
  if (!warn || typeof warn !== 'object') return null;
  if (warn.audible !== 'no') return null;
  const why = WARN_REASON_TEXT[warn.reason] || '鳴っていません';
  return `警告の音が鳴りません（${why}）。昇降機はそのまま動きます`;
}
function ceilingText(ceiling, owner) {
  if (ceiling === null || ceiling === undefined) return {cls: '', text: '天井 —'};
  const value = ceiling || {};
  const standaloneOwner = owner === undefined || owner === null || owner === 'ui' || owner === 'button';
  if (standaloneOwner && value.used !== true && STANDALONE_OFF_TEXT[value.standalone]) {
    return {cls: 'warn', text: STANDALONE_OFF_TEXT[value.standalone]};
  }
  if (value.used !== true && (value.status === null || value.status === undefined)
      && (value.reason === null || value.reason === undefined)) {
    return {cls: '', text: '天井 —'};
  }
  if (value.reason === 'OUT_OF_RANGE') return {cls: '', text: '天井 範囲外'};
  if (value.reason === 'CEILING_STALE' || value.status === 'MISSING'
      || value.mm === null || value.mm === undefined) {
    return {cls: 'ng', text: '天井 値なし'};
  }
  if (value.reason === 'CEILING_NEAR') return {cls: 'warn', text: `天井 ${value.mm} mm`};
  return {cls: '', text: `天井 ${value.mm} mm`};
}
/** 天井を使うか（#stCeil に出す）。持ち主が単体操作のときは standalone の理由を出す */
function ceilingUseText(ceiling, owner) {
  if (ceiling === null || ceiling === undefined) return '—';
  const value = ceiling || {};
  if (value.used === true) return '使う';
  const standaloneOwner = owner === undefined || owner === null || owner === 'ui' || owner === 'button';
  if (standaloneOwner && STANDALONE_OFF_TEXT[value.standalone]) {
    return value.standalone === 'SETTING_OFF' ? '使わない（設定が切）' : '使わない（通信なし）';
  }
  return '使う';
}
function heightText(height_mm, height_ok) {
  if (height_ok === false) return '高さ 読めない';
  if (height_mm === null || height_mm === undefined) return '高さ —';
  return `高さ ${Math.round(height_mm)} mm`;
}
/** 床からの高さ（§4）。読めなければ null */
function floorHeight(height_mm, height_ok, base) {
  if (height_ok === false || height_mm === null || height_mm === undefined) return null;
  return Math.round(Number(base) + Number(height_mm));
}
function floorHeightText(height_mm, height_ok, base) {
  const v = floorHeight(height_mm, height_ok, base);
  return v === null ? '—' : String(v);
}
/** camera_base_mm（有限の数でないときだけ既定。0 は正しい値なのでそのまま使う） */
function baseOrDefault(base) {
  if (base === null || base === undefined || base === '') return CAMERA_BASE_MM_DEFAULT;
  const b = Number(base);
  return isFinite(b) ? b : CAMERA_BASE_MM_DEFAULT;
}
/** 高さの図の満量と目標の上限（下端から）＝ camera_top_mm − camera_base_mm。取れないときは既定の 845（WP-LIFT-27） */
function gaugeFullMm(base, top) {
  if (top === null || top === undefined || top === '') return lift_gauge_full_mm;
  const t = Number(top);
  if (!isFinite(t)) return lift_gauge_full_mm;
  return t - baseOrDefault(base);
}
/** 2 つの高さの差（上端は下端から ○ mm）。どちらか数値でなければ null */
function topDiffMm(base, top) {
  if (base === '' || base === null || base === undefined || top === '' || top === null || top === undefined) return null;
  const b = Number(base);
  const t = Number(top);
  if (!isFinite(b) || !isFinite(t)) return null;
  return t - b;
}
function topDiffText(base, top) {
  const diff = topDiffMm(base, top);
  return diff === null ? null : `上端は下端から ${diff} mm`;
}
/** 目標の入力（床から mm）→ 昇降部へ送る target_mm（下端から）。範囲外・数値でなければ null */
function targetFromFloor(input, base, top) {
  const v = Number(input);
  if (input === '' || input === null || input === undefined || !isFinite(v) || !Number.isInteger(v)) return null;
  const b = baseOrDefault(base);
  if (v < b || v > b + gaugeFullMm(b, top)) return null;
  return v - b;
}
/** 「停止する │ 目標の高さへ」トグルの押せる／押せない（§1.4。入力欄の今の値で毎回計算） */
function toggleState(input, base, height_mm, height_ok, moving, top) {
  if (moving) return {goCan: false, goWhy: '移動中です', stopCan: true, stopWhy: null};
  if (height_ok === false) return {goCan: false, goWhy: '高さが読めません', stopCan: false, stopWhy: '止めるものがありません'};
  if (input === '' || input === null || input === undefined || !isFinite(Number(input)) || !Number.isInteger(Number(input))) {
    return {goCan: false, goWhy: '目標を入れてください', stopCan: false, stopWhy: '止めるものがありません'};
  }
  const b = baseOrDefault(base);
  const full = gaugeFullMm(b, top);
  const target = targetFromFloor(input, b, top);
  if (target === null) return {goCan: false, goWhy: `目標は ${b}〜${b + full} mm`, stopCan: false, stopWhy: '止めるものがありません'};
  const height = Number(height_mm) || 0;
  if (Math.abs(target - height) < 1) return {goCan: false, goWhy: 'すでに目標の高さです', stopCan: false, stopWhy: '止めるものがありません'};
  return {goCan: true, goWhy: null, stopCan: false, stopWhy: '止めるものがありません'};
}
function liftSpeedText(dir, speed, speed_meas) {
  if (dir === 'up') return `上昇中 ${Math.round(Number(speed))} mm/s${speed_meas != null ? `（測定 ${Math.round(Number(speed_meas))} mm/s）` : ''}`;
  if (dir === 'down') return `下降中 ${Math.round(Number(speed))} mm/s${speed_meas != null ? `（測定 ${Math.round(Number(speed_meas))} mm/s）` : ''}`;
  return '';
}
function moveText(dir, speed, speed_meas, bottom) {
  const meas = speed_meas === null || speed_meas === undefined || speed_meas === ''
    ? '' : `（測定 ${Math.round(Number(speed_meas))} mm/s）`;
  if (dir === 'up') return `上昇中 ${Math.round(Number(speed))} mm/s${meas}`;
  if (dir === 'down') return `下降中 ${Math.round(Number(speed))} mm/s${meas}`;
  return bottom ? '停止中・下端' : '停止中';
}
function ownerText(owner, owner_name, busy_label) {
  if (owner === 'ui') return 'この画面';
  if (owner === 'module') {
    if (busy_label) return busy_label;
    if (owner_name) return owner_name;
    return '上部モジュール';
  }
  if (owner === 'button') return '物理ボタン（点検）';
  if (owner === 'arm') return 'アームの制御器';
  return 'なし';
}
function ownerBusyLabel(modules, owner_name) {
  if (!owner_name || !Array.isArray(modules)) return null;
  const found = modules.find((m) => m && m.name === owner_name);
  return found ? found.busy_label : null;
}
function modulesText(modules) {
  if (!Array.isArray(modules) || modules.length === 0) return '未接続';
  return modules.map((m) => {
    const item = m || {};
    const name = item.name || '名前なし';
    const who = item.operator === 'auto' ? '自動' : item.operator === 'human' ? '人' : '不明';
    const role = item.role === 'observe' ? '状態のみ' : '操作可';
    const sensor = item.ceiling_sensor ? '距離計あり' : '距離計なし';
    const ip = item.ip ? ` ${item.ip}` : '';
    return `${name}${ip}（${who}・${role}・${sensor}）`;
  }).join('、');
}
function armConfirmView(arm) {
  const stop = arm ? arm.confirm : null;
  if (typeof stop === 'number' && Number.isInteger(stop)) return {show: true, stop: stop};
  return {show: false, stop: null};
}
function armConfirmMessage(stop) {
  return {t: 'arm_confirm', stop: Number(stop)};
}
function armStatusText(arm) {
  if (!arm) return '—';
  const confirm = armConfirmView(arm);
  if (confirm.show) return '通信できない・確認待ち';
  if (arm.attached !== true) return '未確認';
  if (arm.link !== true) return '付いている・通信できない';
  return arm.out === true ? '通信中・腕が出ている' : '通信中・格納位置';
}
function buttonNoteText(owner) {
  return owner === 'button' ? '物理ボタンで操作中（遠隔からは動かせません）' : null;
}
function stateStale(last_at_ms, now_ms, timeout_ms) {
  if (last_at_ms === null || last_at_ms === undefined) return true;
  return now_ms - last_at_ms > Number(timeout_ms);
}
/** 状態の札（DetailedDesign-ui-th.md §1.2。昇降部の画面は view_reset・power を持たない） */
function pillFor(state, gotoMode, stale) {
  if (stale) return {text: '状態不明', tone: 'warn'};
  if (gotoMode === 'target') return {text: '目標の高さへ移動中', tone: 'go'};
  if (gotoMode === 'bottom') return {text: '下端へ移動中', tone: 'go'};
  if (state) {
    if (state.owner === 'ui' && state.dir === 'up') return {text: '上昇中', tone: 'go'};
    if (state.owner === 'ui' && state.dir === 'down') return {text: '下降中', tone: 'go'};
    if (state.owner === 'button') return {text: '物理ボタンで操作中', tone: ''};
    if (state.owner === 'module') {
      const label = ownerBusyLabel(state.modules, state.owner_name) || state.owner_name || '上部モジュール';
      return {text: label, tone: ''};
    }
  }
  return {text: '', tone: ''};
}
/** 下段の異常（§1.2。平常は空。直近の異常は別に扱う） */
function faultEntries(state, stale, update_phase) {
  const entries = [];
  const update = updateText(update_phase);
  if (update) entries.push({cls: 'ab', blink: false, text: update});
  if (stale) entries.push({cls: 'ab', blink: false, text: '昇降部と切断'});
  if (state) {
    if (!stale) {
      const confirm = armConfirmView(state.arm);
      if (confirm.show || (state.arm && state.arm.link === false)) {
        entries.push({cls: 'ab', blink: false, text: '測定機構と通信できない'});
      }
    }
    if (state.top_detect === false) entries.push({cls: 'ab', blink: true, text: '上端の検知なし'});
  }
  return entries;
}
/** 直近の異常（解消後 recent_fault_ms の間だけ） */
function recentFaultText(recent, now_ms) {
  if (!recent || !recent.text) return null;
  if (now_ms - recent.at >= recent_fault_ms) return null;
  const d = new Date(recent.at);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `直近の異常：${recent.text} ${hh}:${mm}:${ss}`;
}
function validateSettingsDraft(draft) {
  const errors = [];
  const fields = ['min', 'max', 'init'];
  for (const axis of SETTING_AXES) {
    const values = draft[axis.key] || {};
    const numbers = {};
    let bad = false;
    for (const field of fields) {
      const raw = values[field];
      const value = Number(raw);
      if (raw === '' || raw === null || raw === undefined || !isFinite(value)) {
        errors.push({key: axis.key, text: `${axis.name}: 数値を入れてください`});
        bad = true;
        break;
      }
      numbers[field] = value;
    }
    if (bad) continue;
    if (!(numbers.min <= numbers.init && numbers.init <= numbers.max)) {
      errors.push({key: axis.key, text: `${axis.name}: 下限 ≦ 初期値 ≦ 上限 にしてください`});
      continue;
    }
    const outside = fields.some((field) => numbers[field] < axis.abs_low || numbers[field] > axis.abs_high);
    if (outside) {
      errors.push({key: axis.key, text: `${axis.name}: ${axis.abs_low}〜${axis.abs_high} ${axis.unit} の範囲にしてください`});
    }
  }
  const motorRaw = draft[SETTING_MOTOR.key];
  const motorValue = Number(motorRaw);
  if (motorRaw === '' || motorRaw === null || motorRaw === undefined || !isFinite(motorValue)) {
    errors.push({key: SETTING_MOTOR.key, text: `${SETTING_MOTOR.name}: 数値を入れてください`});
  } else if (!Number.isInteger(motorValue)) {
    errors.push({key: SETTING_MOTOR.key, text: `${SETTING_MOTOR.name}: 整数にしてください`});
  } else if (motorValue < SETTING_MOTOR.abs_low || motorValue > SETTING_MOTOR.abs_high) {
    errors.push({key: SETTING_MOTOR.key, text: `${SETTING_MOTOR.name}: ${SETTING_MOTOR.abs_low}〜${SETTING_MOTOR.abs_high} ${SETTING_MOTOR.unit} の整数にしてください`});
  }
  const marginRaw = draft[SETTING_CEILING_MARGIN.key];
  if (marginRaw !== undefined) {
    const margin = SETTING_CEILING_MARGIN;
    const marginValue = Number(marginRaw);
    if (marginRaw === '' || marginRaw === null || typeof marginRaw === 'boolean' || !isFinite(marginValue)) {
      errors.push({key: margin.key, text: `${margin.name}: 数値を入れてください`});
    } else if (!Number.isInteger(marginValue)) {
      errors.push({key: margin.key, text: `${margin.name}: 整数にしてください`});
    } else if (marginValue < margin.abs_low || marginValue > margin.abs_high) {
      errors.push({key: margin.key, text: `${margin.name}: ${margin.abs_low}〜${margin.abs_high} ${margin.unit} の整数にしてください`});
    }
  }
  const ceilingValue = draft[SETTING_CEILING.key];
  if (ceilingValue !== undefined && typeof ceilingValue !== 'boolean') {
    errors.push({key: SETTING_CEILING.key, text: `${SETTING_CEILING.name}: 入か切にしてください`});
  }
  return {ok: errors.length === 0, errors};
}
/** 下端でのカメラの高さ（0〜5000 の整数）。設定の「高さ」区分で使う */
function validateCameraBase(raw) {
  if (raw === '' || raw === null || raw === undefined || typeof raw === 'boolean' || !isFinite(Number(raw))) {
    return {ok: false, text: '下端でのカメラの高さ（床から）: 数値を入れてください'};
  }
  const v = Number(raw);
  if (!Number.isInteger(v)) return {ok: false, text: '下端でのカメラの高さ（床から）: 整数にしてください'};
  if (v < CAMERA_BASE_MM_MIN || v > CAMERA_BASE_MM_MAX) {
    return {ok: false, text: `下端でのカメラの高さ（床から）: ${CAMERA_BASE_MM_MIN}〜${CAMERA_BASE_MM_MAX} mm の整数にしてください`};
  }
  return {ok: true, value: v};
}
/** 上端でのカメラの高さ（床から）（0〜6000 の整数）。設定の「高さ」区分で使う */
function validateCameraTop(raw) {
  if (raw === '' || raw === null || raw === undefined || typeof raw === 'boolean' || !isFinite(Number(raw))) {
    return {ok: false, text: '上端でのカメラの高さ（床から）: 数値を入れてください'};
  }
  const v = Number(raw);
  if (!Number.isInteger(v)) return {ok: false, text: '上端でのカメラの高さ（床から）: 整数にしてください'};
  if (v < CAMERA_TOP_MM_MIN || v > CAMERA_TOP_MM_MAX) {
    return {ok: false, text: `上端でのカメラの高さ（床から）: ${CAMERA_TOP_MM_MIN}〜${CAMERA_TOP_MM_MAX} mm の整数にしてください`};
  }
  return {ok: true, value: v};
}
/** 2 つの高さの組（それぞれの範囲と差 100 mm 以上）。「高さ」区分の保存可否と理由文 */
function validateHeights(baseRaw, topRaw) {
  const base = validateCameraBase(baseRaw);
  if (!base.ok) return {ok: false, text: base.text};
  const top = validateCameraTop(topRaw);
  if (!top.ok) return {ok: false, text: top.text};
  if (top.value - base.value < TOP_DIFF_MIN_MM) {
    return {ok: false, text: `上端でのカメラの高さ（床から）: 下端より ${TOP_DIFF_MIN_MM} mm 以上高くしてください（いま ${top.value - base.value} mm）`};
  }
  return {ok: true, base: base.value, top: top.value, text: ''};
}
function settingsErrorText(errors) {
  if (!errors || !errors.length) return '';
  const first = errors[0].text;
  return errors.length > 1 ? `${first}（ほか ${errors.length - 1} 件）` : first;
}
function provisionalText(names) {
  const body = names && names.length ? names.join(' / ') : 'なし';
  return `仮値で動作中（実測で確定するまで。ここでは変えられない）: ${body}`;
}

/* --- ファームの無線更新（WP-LIFT-23。-ota.md §5。昇降部 → 画面の update フレーム） --- */
const UPDATE_START_TEXT = 'ファームを更新中です。終わると昇降部が再起動します';
const UPDATE_FAILED_TEXT = '更新に失敗しました（前の版のまま動いています）';
/** update フレームの phase から表示の文言（無ければ null） */
function updateText(phase) {
  if (phase === 'start') return UPDATE_START_TEXT;
  if (phase === 'failed') return UPDATE_FAILED_TEXT;
  return null;
}
/** update の phase で操作のボタンを無効にするか（start の間だけ） */
function updateDisablesButtons(phase) {
  return phase === 'start';
}

/* --- 画面の状態 --- */
let socket = null;
let last_state = null;
let last_state_at_ms = null;
let current_settings = null;
let current_speeds = null;
let hold_timer = null;
let hold_dir = null;
let hold_press = 0;
let press_seq = 0;
let last_dir = 'stop';
let sliders = null;
let outs = null;
let arm_confirm_stop = null;
let goto_mode = null;
let goto_press = 0;
let goto_target = null;  // 昇降部へ送る target_mm（下端から）
let goto_since = 0;
let goto_timer = null;
let goto_streak = 0;
let goto_band = '';
let settings_draft = null;
let base_value = CAMERA_BASE_MM_DEFAULT; // 設定の camera_base_mm（取れなければ 2455）
let base_available = true;               // false のとき「昇降部から取れない」を出す
let top_value = CAMERA_TOP_MM_DEFAULT;   // 設定の camera_top_mm（取れなければ範囲・満量は 845）
let top_available = true;                // false のとき上端の欄は無効（古い昇降部。PUT に載せない）
let heights_fetched = false;             // 設定画面を開いてから GET /api/settings を取り直せたか（古い高さでの保存を防ぐ）
let heights_fetch_seq = 0;               // 取り直しの世代（古い返事で新しい欄を上書きしない）
const HEIGHTS_FETCH_FAILED_TEXT = '昇降部から取れないため保存できません';
let recent_fault = null;                 // 直近の異常 {text, at}
let update_phase = null;                 // ファームの無線更新の phase（'start' / 'failed' / null）
let why_el = null;
let why_timer = 0;

const $ = (id) => document.getElementById(id);
function nowMs() { return performance.now(); }
function cameraBase() {
  return Number.isFinite(Number(base_value)) ? Number(base_value) : CAMERA_BASE_MM_DEFAULT;
}
/** 設定の camera_top_mm。昇降部が対応していないときは null（範囲・満量は既定の 845 に戻る） */
function cameraTop() {
  if (!top_available) return null;
  return Number.isFinite(Number(top_value)) ? Number(top_value) : null;
}

/* --- 固定論理キャンバスを拡大（モックアップの fit と同じ） --- */
function fit() {
  const app = $('app');
  const portrait = innerWidth < innerHeight;
  app.classList.toggle('portrait', portrait);
  const W = portrait ? 960 : 1280;
  const H = portrait ? 1280 : 720;
  const stage = $('stage');
  const k = Math.min(stage.clientWidth / W, stage.clientHeight / H);
  app.style.transform = `scale(${k})`;
}
if (typeof addEventListener === 'function') addEventListener('resize', fit);

/* --- 押せない理由の吹き出し（モックアップの showWhy） --- */
function showWhy(btn) {
  const why = btn.dataset.why;
  if (!why) return;
  const app = $('app');
  why_el?.remove();
  why_el = document.createElement('div');
  why_el.className = 'why';
  why_el.textContent = '押せません　' + why;
  app.appendChild(why_el);
  const k = app.getBoundingClientRect().width / app.offsetWidth;
  const a = app.getBoundingClientRect();
  const r = btn.getBoundingClientRect();
  why_el.style.left = `${(r.left - a.left) / k}px`;
  why_el.style.top = `${(r.top - a.top) / k - why_el.offsetHeight - 14}px`;
  clearTimeout(why_timer);
  why_timer = setTimeout(() => why_el?.remove(), 2500);
}
function setDis(el, why) {
  if (!el) return;
  el.classList.toggle('dis', !!why);
  el.dataset.why = why || '';
}

/* --- 昇降部とのやりとり --- */
function send(message) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}
function connect() {
  if (socket) return;
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  try {
    socket = new WebSocket(`${scheme}//${location.host}/ws/ui`);
  } catch (error) {
    socket = null;
    return;
  }
  socket.addEventListener('message', (event) => {
    let data = null;
    try { data = JSON.parse(event.data); } catch (error) { return; }
    if (data && data.type === 'update') {
      if (updateText(data.phase)) update_phase = data.phase;
      render();
      return;
    }
    if (!data || data.t !== 'state') return;
    last_state = data;
    last_state_at_ms = nowMs();
    render();
  });
  socket.addEventListener('close', () => {
    socket = null;
    if (goto_mode) clearGoto();
  });
}
/* GET /api/settings の結果を覚える（速度スライダーには触らない。取り直しで今の位置を初期値へ戻さないため） */
function applyFetchedSettings(settings) {
  current_settings = settings;
  if (settings && settings[SETTING_CAMERA_BASE.key] !== undefined
      && settings[SETTING_CAMERA_BASE.key] !== null) {
    base_value = settings[SETTING_CAMERA_BASE.key];
    base_available = true;
  } else {
    base_available = false;
  }
  if (settings && settings[SETTING_CAMERA_TOP.key] !== undefined
      && settings[SETTING_CAMERA_TOP.key] !== null
      && Number.isFinite(Number(settings[SETTING_CAMERA_TOP.key]))) {
    top_value = settings[SETTING_CAMERA_TOP.key];
    top_available = true;
  } else {
    top_available = false;
  }
}
function loadSettings() {
  fetch('/api/settings')
    .then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
    .then((body) => {
      applyFetchedSettings(body.settings);
      heights_fetched = true;
      applySettings(body.settings);
      render();
    })
    .catch(() => {
      base_available = false;
      top_available = false;
    });
}
/**
 * 設定画面を開くときに設定を取り直す。返事が来るまで「高さ」の欄と保存は無効
 * （別の画面が変えた上端を、開いたままの古い画面が下端だけ直して戻さないため）。
 * 失敗したら無効のまま理由を出す。速度スライダーの今の位置は変えない。
 */
function refreshSettings() {
  const seq = ++heights_fetch_seq;
  heights_fetched = false;
  $('stBase').disabled = true;
  $('stTop').disabled = true;
  $('saveBase').disabled = true;
  $('stHeightNote').textContent = '';
  fetch('/api/settings')
    .then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
    .then((body) => {
      if (seq !== heights_fetch_seq || !body || !body.settings) return;
      applyFetchedSettings(body.settings);
      heights_fetched = true;
      $('stBase').value = String(cameraBase());
      if (top_available && cameraTop() !== null) $('stTop').value = String(cameraTop());
      $('stBase').disabled = false;
      $('stTop').disabled = !top_available;
      validateHeightInputs();
      render();
    })
    .catch(() => {
      if (seq !== heights_fetch_seq) return;
      heights_fetched = false;
      $('stBase').disabled = true;
      $('stTop').disabled = true;
      $('saveBase').disabled = true;
      $('stHeightNote').textContent = HEIGHTS_FETCH_FAILED_TEXT;
    });
}

/* --- 速度スライダー --- */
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
    outs[axis.key].textContent = formatSpeed(spec.value);
  }
}
function speedOf(dir) {
  const key = dir === 'up' ? 'lift_up' : 'lift_down';
  const value = Number((current_speeds || {})[key]);
  return isFinite(value) ? value : 0;
}

/* --- 押している間だけ動く --- */
function sendHold() {
  if (!hold_dir) return;
  send(holdMessage(hold_press, hold_dir, speedOf(hold_dir)));
}
function startHold(dir) {
  if (hold_dir === dir) return;
  endHold();
  endGoto();
  if (isNewPress(last_dir, dir)) press_seq += 1;
  last_dir = dir;
  hold_dir = dir;
  hold_press = press_seq;
  sendHold();
  hold_timer = setInterval(sendHold, ui_hold_period_ms);
}
function endHold() {
  if (hold_timer !== null) { clearInterval(hold_timer); hold_timer = null; }
  if (!hold_dir) return;
  const press = hold_press;
  hold_dir = null;
  last_dir = 'stop';
  send(releaseMessage(press));
}

/* --- 目標の高さへ・下端へ（spec §1.7。目標は床からの mm で入れる） --- */
function clearGoto() {
  if (goto_timer !== null) { clearInterval(goto_timer); goto_timer = null; }
  goto_mode = null;
  goto_target = null;
  goto_streak = 0;
  last_dir = 'stop';
  render();
}
function endGoto() {
  if (!goto_mode) return;
  const press = goto_press;
  goto_band = '';
  clearGoto();
  send(releaseMessage(press));
}
function gotoTick() {
  if (!goto_mode || !last_state) return;
  if (goto_mode === 'target') {
    if (gotoFinished(last_state, goto_press, goto_target)) {
      const g = last_state.goto || {};
      goto_band = `着きました（目標 ${cameraBase() + goto_target} mm）`;
      if (g.status !== 'ARRIVED') goto_band = `着かなかった${gotoReasonText(g.reason)}`;
      clearGoto();
      return;
    }
    const height = last_state.height_ok === false ? 0 : Number(last_state.height_mm) || 0;
    send(gotoMessage(goto_press, goto_target, gotoSpeed(goto_target, height, {up: speedOf('up'), down: speedOf('down')})));
    return;
  }
  const result = bottomFinished(last_state, goto_since, nowMs(), goto_streak, ui_goto_grace_ms);
  goto_streak = result.streak;
  if (result.finished) {
    goto_band = last_state.bottom === true
      ? '着きました（下端）'
      : `着かなかった${gotoReasonText(last_state.reason)}`;
    clearGoto();
    return;
  }
  send(holdMessage(goto_press, 'down', speedOf('down')));
}
function gotoReasonText(reason) {
  const found = reasonText(reason);
  return found ? `（${found.text}）` : '';
}
function startTarget() {
  const input = $('gotoTarget');
  const target = input ? targetFromFloor(input.value, cameraBase()) : null;
  if (target === null) return;
  endHold();
  endGoto();
  press_seq += 1;
  goto_mode = 'target';
  goto_press = press_seq;
  goto_target = target;
  goto_since = nowMs();
  goto_streak = 0;
  goto_band = '';
  last_dir = 'stop';
  gotoTick();
  goto_timer = setInterval(gotoTick, ui_hold_period_ms);
  render();
}
function startBottom() {
  endHold();
  endGoto();
  press_seq += 1;
  goto_mode = 'bottom';
  goto_press = press_seq;
  goto_target = null;
  goto_since = nowMs();
  goto_streak = 0;
  goto_band = '';
  gotoTick();
  goto_timer = setInterval(gotoTick, ui_hold_period_ms);
  render();
}
function bindHoldButtons() {
  document.querySelectorAll('.hold').forEach((button) => {
    const dir = button.dataset.axis === 'lift_down' ? 'down' : 'up';
    button.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      if (button.classList.contains('dis')) { showWhy(button); return; }
      if (button.setPointerCapture) button.setPointerCapture(event.pointerId);
      button.classList.add('on');
      startHold(dir);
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

/* --- 描画 --- */
function setMark(el, kind, text) {
  el.innerHTML = `<span class="mark ${kind}">${kind === 'ok' ? '✓' : kind === 'ng' ? '×' : '—'}</span>${text}`;
}
const WARN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l10 18H2z"/><path d="M12 10v5"/><circle cx="12" cy="18" r=".6" fill="currentColor"/></svg>';

function renderHeader(stale) {
  const app = $('app');
  const state = last_state;
  // 偽物のモード: 偽の昇降部（fw が fake- で始まる。従来の判定のまま）
  const dev = state && typeof state.fw === 'string' && state.fw.startsWith('fake');
  app.classList.toggle('dev', !!dev);
  const pill = pillFor(state, goto_mode, stale);
  const pillEl = $('statePill');
  pillEl.textContent = pill.text;
  pillEl.dataset.tone = pill.tone;
  // 下段
  const entries = faultEntries(state, stale, update_phase);
  const now = Date.now();
  if (entries.length) {
    recent_fault = {text: entries[0].text, at: now};
  }
  const parts = entries.map((e) => `<span class="al ${e.cls}${e.blink ? ' blink' : ''}">${WARN_SVG}${e.text}</span>`);
  if (!entries.length) {
    const recent = recentFaultText(recent_fault, now);
    if (recent) parts.push(`<span class="al past">${recent}</span>`);
  }
  $('faultBox').innerHTML = parts.join('');
}

function render() {
  const state = last_state;
  const stale = stateStale(last_state_at_ms, nowMs(), ui_state_timeout_ms);
  renderHeader(stale);
  if (!state) return;
  const modules = Array.isArray(state.modules) ? state.modules : [];
  const base = cameraBase();

  // 床からの高さと測った速さ
  $('height').innerHTML = floorHeightText(state.height_mm, state.height_ok, base) + '<small>mm</small>';
  $('liftSpeed').textContent = liftSpeedText(state.dir, state.speed, state.speed_meas);

  // 主表示
  const height = state.height_ok === false ? 0 : Number(state.height_mm) || 0;
  const full = gaugeFullMm(base, cameraTop());
  const pct = `${Math.min(100, Math.max(0, (height / full) * 100))}%`;
  const fill = document.querySelector('#gauge .fill');
  if (fill) fill.style.height = pct;
  const bigFill = document.querySelector('#liftFig .fill');
  if (bigFill) bigFill.style.height = pct;
  $('stPos').textContent = state.height_ok === false ? '—読めない' : `${Math.round(height)} mm`;
  setMark($('stBottom'), state.bottom ? 'ok' : 'na', state.bottom ? '押されている' : '離れている');
  setMark($('stModule'), modules.length ? 'ok' : 'na', modulesText(modules));
  const armText = armStatusText(state.arm);
  setMark($('stArm'), armText === '—' || armText === '未確認' ? 'na' : armText.includes('できない') ? 'ng' : 'ok', armText);
  $('stCeil').textContent = ceilingUseText(state.ceiling === undefined ? null : state.ceiling, state.owner);

  // 帯（止めた理由・着きました・物理ボタン）。押せない理由は吹き出しが担当
  const reason = reasonText(state.reason);
  const buttonNote = buttonNoteText(state.owner);
  const warn = warnText(state.warn);
  const bandText = warn
    ? (goto_mode || goto_band || buttonNote || (reason ? reason.text : '')
        ? `${warn} ${goto_mode
            ? (goto_mode === 'target' ? `目標の高さへ移動中（${base + goto_target} mm）` : '下端へ移動中')
            : goto_band || buttonNote || (reason ? reason.text : '')}`
        : warn)
    : goto_mode
    ? (goto_mode === 'target' ? `目標の高さへ移動中（${base + goto_target} mm）` : '下端へ移動中')
    : goto_band || buttonNote || (reason ? reason.text : '');
  const band = $('band');
  const arrived = !goto_mode && !!goto_band && goto_band.startsWith('着きました');
  band.innerHTML = bandText ? `${arrived ? '' : WARN_SVG}${bandText}` : '';
  band.classList.toggle('show', !!bandText);
  band.classList.toggle('ok', !!arrived);

  // 確認の窓（ヘッダの下だけを覆うのは style.css の .win）
  const confirm = armConfirmView(state.arm);
  arm_confirm_stop = confirm.stop;
  $('armConfirm').classList.toggle('show', confirm.show);

  // ファームの無線更新の途中は操作のボタンを無効にする（failed で元に戻す）
  const updating = updateDisablesButtons(update_phase);
  const updateWhy = updating ? UPDATE_START_TEXT : null;

  // トグル（停止する │ 目標の高さへ）
  const input = $('gotoTarget');
  const togg = toggleState(input ? input.value : '', base, state.height_mm, state.height_ok, !!goto_mode, cameraTop());
  const goBtn = $('gotoGo');
  const stopBtn = $('gotoStop');
  goBtn.classList.toggle('can', updating ? false : togg.goCan);
  goBtn.classList.toggle('next', updating ? false : togg.goCan);
  setDis(goBtn, updateWhy || (togg.goCan ? null : togg.goWhy));
  stopBtn.classList.toggle('can', updating ? false : togg.stopCan);
  setDis(stopBtn, updateWhy || (togg.stopCan ? null : togg.stopWhy));
  $('app').classList.toggle('auto', !!goto_mode);

  // 下端へ
  const bottomBtn = $('gotoBottom');
  setDis(bottomBtn, updateWhy || (goto_mode ? '移動中です' : state.bottom === true ? 'すでに下端です' : null));

  // ホールド（押せないときは .dis＋吹き出し）
  const confirmWhy = confirm.show ? '測定機構の確認待ち' : null;
  const cutWhy = stale ? '昇降部と切断' : null;
  document.querySelectorAll('.hold').forEach((b) => {
    setDis(b, updateWhy || cutWhy || confirmWhy || (b.dataset.axis === 'lift_down' && state.bottom === true && state.dir === 'stop' && !goto_mode ? '下端です' : null));
  });

  // 設定の「端末と接続」
  $('cnClients').textContent = `${state.ui_clients || 0} 台`;
  $('cnOwner').textContent = ownerText(state.owner, state.owner_name, ownerBusyLabel(modules, state.owner_name));
  $('stProv').textContent = state.provisional && state.provisional.length
    ? provisionalText(state.provisional) : 'なし';
  // 設定の画面を開いているあいだは欄を書き換えない（下端と上端の両方を編集中に、
  // フォーカスを外れた欄がサーバーの値へ戻ってしまうため。値は開くときに寄せる）
  const settingsShown = $('scSet').classList.contains('show');
  if (!base_available) {
    $('stBaseNote').textContent = '昇降部から取れない（表示は 2455 mm で出しています）';
  } else if (!settingsShown && !$('stBase').matches(':focus')) {
    $('stBase').value = String(base);
    $('stBaseNote').textContent = '';
  }
  // 取り直しの途中は高さの欄を編集させない（返事で利用者の編集を黙って上書きしないため）
  if (!heights_fetched) {
    $('stBase').disabled = true;
    $('saveBase').disabled = true;
  }
  if (!top_available) {
    $('stTop').disabled = true;
    $('stTopNote').textContent = 'この昇降部は上端の設定に対応していません（古いファーム。保存しても送りません）';
  } else {
    $('stTop').disabled = !heights_fetched;
    if (!settingsShown && !$('stTop').matches(':focus')) $('stTop').value = String(cameraTop());
    updateTopNote();
  }
}
/** 「高さ」区分の注記（上端は下端から ○ mm＋機械の上端より手前の値にする）と保存可否 */
function updateTopNote() {
  const diffText = topDiffText($('stBase').value, $('stTop').value);
  $('stTopNote').textContent = diffText ? `${diffText}。${TOP_WARNING_TEXT}` : TOP_WARNING_TEXT;
}
function validateHeightInputs() {
  updateTopNote();
  if (!top_available) {
    $('saveBase').disabled = !heights_fetched;
    return heights_fetched;
  }
  const checked = validateHeights($('stBase').value, $('stTop').value);
  $('saveBase').disabled = !checked.ok || !heights_fetched;
  return checked.ok && heights_fetched;
}

function tick() {
  if (current_settings === null) loadSettings();
  if (!socket) connect();
  render();
}

/* --- 設定の画面 --- */
function showSettings() {
  $('scMain').classList.remove('show');
  $('scSet').classList.add('show');
  $('screenName').textContent = '設定';
  buildSettingsBody(current_settings || {}, (last_state && last_state.provisional) || []);
  $('stBase').value = String(cameraBase());
  if (top_available && cameraTop() !== null) $('stTop').value = String(cameraTop());
  validateHeightInputs();
  refreshSettings();
}
function showMain() {
  $('scSet').classList.remove('show');
  $('scMain').classList.add('show');
  $('screenName').textContent = '昇降部';
}
function buildSettingsBody(settings, provisional) {
  settings_draft = {};
  for (const axis of SETTING_AXES) {
    const current = settings[axis.key] || {};
    settings_draft[axis.key] = {
      min: current.min === undefined ? '' : current.min,
      max: current.max === undefined ? '' : current.max,
      init: current.init === undefined ? '' : current.init,
    };
  }
  const motorCurrent = (settings || {})[SETTING_MOTOR.key];
  settings_draft[SETTING_MOTOR.key] = motorCurrent === undefined ? '' : motorCurrent;
  const marginCurrent = (settings || {})[SETTING_CEILING_MARGIN.key];
  settings_draft[SETTING_CEILING_MARGIN.key] =
    marginCurrent === undefined || marginCurrent === null ? SETTING_CEILING_MARGIN.default : marginCurrent;
  settings_draft[SETTING_CEILING.key] = (settings || {})[SETTING_CEILING.key] !== false;
  if (settings && settings[SETTING_CAMERA_TOP.key] !== undefined && settings[SETTING_CAMERA_TOP.key] !== null
      && Number.isFinite(Number(settings[SETTING_CAMERA_TOP.key]))) {
    top_value = settings[SETTING_CAMERA_TOP.key];
    top_available = true;
  }
  // 天井の区分（#stStandalone / #stMargin）。昇降部が対応していなければ押せない
  const supported = (settings || {})[SETTING_CEILING.key] !== undefined
    || (settings || {})[SETTING_CEILING_MARGIN.key] !== undefined;
  settings_draft.__unsupported = !supported;
  $('stStandalone').checked = settings_draft[SETTING_CEILING.key];
  $('stMargin').value = settings_draft[SETTING_CEILING_MARGIN.key];
  $('stStandalone').disabled = !supported;
  $('stMargin').disabled = !supported;
  $('saveCeil').disabled = !supported;
  $('stCeilNote').textContent = supported
    ? '上部モジュールの距離計から天井までこの距離以下なら上昇しない（既定 500）'
    : 'この昇降部は天井の設定に対応していません（古いファーム。保存しても送りません）';

  const body = $('stBody');
  body.innerHTML = SETTING_AXES.map((axis) => {
    const cells = ['min', 'max', 'init']
      .map((field) => `<td><input type="number" inputmode="decimal" data-axis="${axis.key}" data-f="${field}" value="${settings_draft[axis.key][field]}"></td>`)
      .join('');
    return `<tr data-key="${axis.key}"><td>${axis.name}</td>${cells}<td>${axis.unit}</td></tr>`;
  }).join('') +
    `<tr data-key="${SETTING_MOTOR.key}"><td class="wrapcell">${SETTING_MOTOR.name}</td><td colspan="3"><input type="number" inputmode="decimal" data-axis="${SETTING_MOTOR.key}" value="${settings_draft[SETTING_MOTOR.key]}"></td><td>${SETTING_MOTOR.unit}</td></tr>`;
  body.querySelectorAll('input').forEach((input) => {
    input.addEventListener('input', () => {
      if (input.dataset.axis === SETTING_CEILING.key) {
        settings_draft[SETTING_CEILING.key] = input.checked;
      } else if (input.dataset.axis === SETTING_MOTOR.key) {
        settings_draft[SETTING_MOTOR.key] = input.value;
      } else if (input.dataset.axis === SETTING_CEILING_MARGIN.key) {
        settings_draft[SETTING_CEILING_MARGIN.key] = input.value;
      } else {
        settings_draft[input.dataset.axis][input.dataset.f] = input.value;
      }
      validateSettingsInputs();
    });
  });
  validateSettingsInputs();
}
function validateSettingsInputs() {
  const {errors} = validateSettingsDraft(settings_draft);
  const badKeys = {};
  for (const error of errors) badKeys[error.key] = true;
  for (const axis of SETTING_AXES) {
    const row = document.querySelector(`#stBody tr[data-key="${axis.key}"]`);
    if (!row) continue;
    const bad = !!badKeys[axis.key];
    row.querySelectorAll('input').forEach((input) => input.classList.toggle('bad', bad));
  }
  $('stErr').textContent = settingsErrorText(errors);
  $('saveSpeed').disabled = errors.length > 0;
  // 天井の区分は天井の 2 項目の誤りでだけ無効にする
  const ceilBad = errors.some((e) => e.key === SETTING_CEILING.key || e.key === SETTING_CEILING_MARGIN.key);
  const ceilEl = $('saveCeil');
  if (ceilEl) ceilEl.disabled = ceilBad || (settings_draft && settings_draft.__unsupported === true);
  return errors.length === 0;
}
/** 速度の設定（+出力上限と天井）をまとめて送る。高さ（下端・上端）は載せない
 * （「高さ」区分の保存だけが載せる。開いたままの別の画面が古い高さへ戻さないため。WP-LIFT-27） */
function speedPayload() {
  const payload = {};
  for (const axis of SETTING_AXES) {
    const values = settings_draft[axis.key];
    payload[axis.key] = {min: Number(values.min), max: Number(values.max), init: Number(values.init)};
  }
  payload[SETTING_MOTOR.key] = Number(settings_draft[SETTING_MOTOR.key]);
  payload[SETTING_CEILING_MARGIN.key] = Number(settings_draft[SETTING_CEILING_MARGIN.key]);
  payload[SETTING_CEILING.key] = settings_draft[SETTING_CEILING.key] !== false;
  return payload;
}
async function putSettings(payload) {
  const response = await fetch('/api/settings', {
    method: 'PUT',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload),
  });
  if (response.status === 400) {
    const body = await response.json().catch(() => ({}));
    const reasons = Array.isArray(body.errors) ? body.errors : [];
    $('stErr').textContent = reasons.length ? reasons.join(' / ') : '保存できません（理由が分かりませんでした）';
    return null;
  }
  if (!response.ok) {
    $('stErr').textContent = '保存できません（サーバーのエラー）';
    return null;
  }
  // 成功の返事の settings を返す（送った本文で置き換えると、載せなかった高さが消えるため）
  const body = await response.json().catch(() => ({}));
  return body && body.settings ? body.settings : {};
}
function savedToast(saved) {
  // 返事といま持っている設定を合成する（速度・天井の保存では高さを送らないので、
  // 返事に高さが無くても画面が持つ高さは消えない）
  const merged = Object.assign({}, current_settings || {}, saved || {});
  current_settings = merged;
  saved = merged;
  if (merged[SETTING_CAMERA_BASE.key] !== undefined && merged[SETTING_CAMERA_BASE.key] !== null) {
    base_value = merged[SETTING_CAMERA_BASE.key];
    base_available = true;
  }
  if (merged[SETTING_CAMERA_TOP.key] !== undefined && merged[SETTING_CAMERA_TOP.key] !== null
      && Number.isFinite(Number(merged[SETTING_CAMERA_TOP.key]))) {
    top_value = merged[SETTING_CAMERA_TOP.key];
    top_available = true;
  }
  applySettings(saved);
  render();
  const toast = $('toast');
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 1500);
}
async function saveSpeedSettings() {
  if (!validateSettingsInputs()) return;
  const saved = await putSettings(speedPayload());
  if (saved) savedToast(saved);
}
/** 天井の区分の保存（速度の設定も一緒に送る。欠けると昇降部が 400 を返す） */
async function saveCeilSettings() {
  settings_draft[SETTING_CEILING.key] = $('stStandalone').checked;
  settings_draft[SETTING_CEILING_MARGIN.key] = $('stMargin').value;
  if (!validateSettingsInputs()) return;
  const saved = await putSettings(speedPayload());
  if (saved) savedToast(saved);
}
async function saveBaseSetting() {
  if (!heights_fetched) return; // 取り直せていない（古い高さで保存しない）
  // 「高さ」区分の保存だけが下端・上端の高さを載せる（昇降部が対応しているときだけ上端も）
  const checked = top_available
    ? validateHeights($('stBase').value, $('stTop').value)
    : validateCameraBase($('stBase').value);
  if (!checked.ok) {
    $('stErr').textContent = checked.text;
    validateHeightInputs();
    return;
  }
  // 速度の設定も一緒に送る（欠けると昇降部が 400 を返す。高さが無ければ今の値を保つ）
  const payload = speedPayload();
  payload[SETTING_CAMERA_BASE.key] = checked.base !== undefined ? checked.base : checked.value;
  if (top_available) payload[SETTING_CAMERA_TOP.key] = checked.top;
  const saved = await putSettings(payload);
  if (saved) {
    base_available = true;
    savedToast(saved);
  }
}

/* --- 組み立て --- */
function initApp() {
  sliders = {lift_up: $('sUp'), lift_down: $('sDown')};
  outs = {lift_up: $('oUp'), lift_down: $('oDown')};
  for (const key of Object.keys(sliders)) {
    sliders[key].addEventListener('input', (event) => {
      if (!current_speeds) current_speeds = {};
      current_speeds[key] = Number(event.target.value);
      outs[key].textContent = formatSpeed(event.target.value);
    });
  }
  bindHoldButtons();
  $('gotoGo').addEventListener('click', () => {
    if ($('gotoGo').classList.contains('dis')) { showWhy($('gotoGo')); return; }
    startTarget();
  });
  $('gotoStop').addEventListener('click', () => {
    if ($('gotoStop').classList.contains('dis')) { showWhy($('gotoStop')); return; }
    endGoto();
  });
  $('gotoBottom').addEventListener('click', () => {
    if ($('gotoBottom').classList.contains('dis')) { showWhy($('gotoBottom')); return; }
    startBottom();
  });
  $('gotoTarget').addEventListener('input', render);
  $('openSettings').addEventListener('click', showSettings);
  $('setBack').addEventListener('click', showMain);
  document.querySelectorAll('#secList button').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('#secList button').forEach((b) => b.classList.toggle('on', b === button));
      document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('show', p.dataset.pane === button.dataset.sec));
    });
  });
  $('stStandalone').addEventListener('input', () => { settings_draft[SETTING_CEILING.key] = $('stStandalone').checked; validateSettingsInputs(); });
  $('stMargin').addEventListener('input', () => { settings_draft[SETTING_CEILING_MARGIN.key] = $('stMargin').value; validateSettingsInputs(); });
  $('stBase').addEventListener('input', validateHeightInputs);
  $('stTop').addEventListener('input', validateHeightInputs);
  $('saveSpeed').addEventListener('click', saveSpeedSettings);
  $('saveCeil').addEventListener('click', saveCeilSettings);
  $('saveBase').addEventListener('click', saveBaseSetting);
  $('acOk').addEventListener('click', () => {
    if (arm_confirm_stop === null) return;
    send(armConfirmMessage(arm_confirm_stop));
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { endHold(); endGoto(); }
  });
  addEventListener('pagehide', () => { endHold(); endGoto(); });
  fit();
  if (typeof addEventListener === 'function') addEventListener('resize', fit);
  loadSettings();
  connect();
  setInterval(tick, ui_tick_ms);
}
if (typeof document !== 'undefined') initApp();

if (typeof module === 'object' && module !== null) {
  module.exports = {
    holdMessage, releaseMessage, gotoMessage, gotoSpeed, gotoFinished, bottomFinished,
    isNewPress, sliderSpec, ui_goto_grace_ms, recent_fault_ms,
    formatSpeed, reasonText, warnText, ceilingText, ceilingUseText, heightText, floorHeightText, targetFromFloor,
    toggleState, liftSpeedText, pillFor, faultEntries, recentFaultText,
    ownerText, buttonNoteText, moveText, stateStale,
    ownerBusyLabel, modulesText, armConfirmView, armConfirmMessage, armStatusText,
    validateSettingsDraft, validateCameraBase, validateCameraTop, validateHeights, topDiffText, gaugeFullMm, settingsErrorText, provisionalText,
    updateText, updateDisablesButtons, UPDATE_START_TEXT, UPDATE_FAILED_TEXT,
    SETTING_AXES, SETTING_MOTOR, SETTING_CEILING, SETTING_CEILING_MARGIN, SETTING_CAMERA_BASE, SETTING_CAMERA_TOP, MOTOR_NOTE,
  };
}
