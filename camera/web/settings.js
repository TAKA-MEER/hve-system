/* ============================================================
   設定の画面（画面の切り替えは app.js が行い、このファイルは中身を受け持つ）
   spec Spec-ui.md §2。区分ごとに保存する:
   - 速度（#stBody。4 項目の下限・上限・初期値とモータへの出力の上限）→ #saveSpeed
   - 天井（#stStandalone・#stMargin）→ #saveCeil
   - ヨーの原点取りのセンサ（#ylOn・#ylOff）→ #ylSave（PUT /api/yaw_line）
   - カメラの操作（#ctlStick・#ctlPad・#pitchInvert。端末ごと。localStorage。すぐ効く）
   - 高さ（#stBase・#stTop）→ #saveBase
   速度・天井・高さはサーバー（PUT /api/settings）の取り決め（4 軸と motor_max_pct を必須とする）により、
   現在の値に変えたものを重ねてまとめて送る。

   DOM に触れない部分は validateSettingsDraft()・validateCeilingDraft()・validateBaseDraft()・
   validateYawLineDraft()・settingsErrorText() に分ける
   （camera/web/tests/web.test.js から Node の組み込みの試験で確かめる）。
   保存できたときは `hve_settings_saved` を document に流す。スライダーの
   更新などは app.js が見る側（app.js はこの画面を読み書きしない）。
   ============================================================ */

/* 設定できる項目。名前・単位・絶対的な範囲（protocol §3 の検証に対応） */
const SETTING_AXES = [
  {key: 'lift_up',   name: '上昇',   unit: 'mm/s',  abs_low: 0,   abs_high: 255, step: 1},
  {key: 'lift_down', name: '下降',   unit: 'mm/s',  abs_low: 0,   abs_high: 255, step: 1},
  {key: 'pitch',     name: 'ピッチ', unit: 'deg/s', abs_low: 0.1, abs_high: 60,  step: 0.5},
  {key: 'yaw',       name: 'ヨー',   unit: 'deg/s', abs_low: 0.1, abs_high: 60,  step: 0.5},
];

/* モータへの出力の上限 [%]（spec Spec-ui.md §2.1）。速度の 3 値ではなく 1 値 */
const SETTING_MOTOR = {
  key: 'motor_max_pct', name: 'モータへの出力の上限', unit: '%',
  abs_low: 10, abs_high: 100, step: 1,
};
/* 単体の操作でも天井で止めるか（spec Spec-ui.md §2.2。真偽値。昇降部が持つ）。
   昇降部が対応していない（GET に無い）ときは欄を無効にし、PUT にも載せない */
const SETTING_CEILING = {key: 'ceiling_standalone', name: '単体の操作でも天井で止める'};
/* 天井の閾値 [mm]（spec Spec-ui.md §2.3。150〜3000 の整数。昇降部が持つ）。
   上部モジュールの距離計から天井までこの距離以下なら上昇しない。
   昇降部が対応していない（GET に無い）ときは欄を無効にし、PUT にも載せない */
const SETTING_CEILING_MARGIN = {
  key: 'ceiling_margin_mm', name: '天井の閾値', unit: 'mm', abs_low: 150, abs_high: 3000, step: 1,
};
/* 下端でのカメラの高さ（床から）[mm]（spec Spec-ui.md §2・ui-th §4。昇降部が持つ）。
   昇降部が対応していない（GET に無い）ときは欄を無効にし、PUT にも載せない。
   画面は 2455 で表示し、「昇降部から取れない」と出す */
const SETTING_BASE = {
  key: 'camera_base_mm', name: '下端でのカメラの高さ', unit: 'mm', abs_low: 0, abs_high: 5000, step: 1,
};
const CAMERA_BASE_DEFAULT = 2455;
/* 上端でのカメラの高さ（床から）[mm]（spec Spec-ui.md §2.5・protocol §3。昇降部が持つ）。
   昇降部が対応していない（GET に無い）ときは欄を無効にし、PUT にも載せない。
   画面は 3300 で表示し、「昇降部が対応していません」と出す（下端と同じ扱い） */
const SETTING_TOP = {
  key: 'camera_top_mm', name: '上端でのカメラの高さ', unit: 'mm', abs_low: 0, abs_high: 6000, step: 1,
};
const CAMERA_TOP_DEFAULT = 3300;
/* 上端 − 下端の下限 [mm]（protocol §3。これ未満は保存できない） */
const TOP_DIFF_MIN_MM = 100;
/* 上端の欄の添え書き（機械の上端より手前にする警告。保存の正しさは差 100 以上で見る） */
const TOP_WARNING_TEXT = '機械の上端より手前の値にする';
/* ヨーの原点取りのセンサのしきい値（spec Spec-ui.md §2.4。カメラモジュールが持ち、昇降部と別に保存する）
   白とみなす値 `on_raw`・白でないとみなす値 `off_raw`。0〜1023 の整数で同じ値は不可。
   `on > off` なら「白で値が上がる」、逆なら下がるセンサとして扱う（UNO 側が向きを決める）。 */
const SETTING_YAW_LINE = {
  onKey: 'on_raw', offKey: 'off_raw',
  onName: '白とみなす値', offName: '白でないとみなす値',
  name: 'ヨーの原点取りのセンサ', absLow: 0, absHigh: 1023,
};
/* 設定画面の添え書き（spec §2.1 の「モータの定格電圧 ÷ 電源電圧」） */
const MOTOR_NOTE = 'モータの定格電圧 ÷ 電源電圧（12 V のモータを 24 V で回すなら 50）';
const CEILING_UNSUPPORTED_TEXT = '昇降部が対応していません';

/* 画面に出している下書き。閉じる操作では元に戻さない（保存しない） */
let settings_draft = null;
/* 設定画面を開いてから GET /api/settings を取り直せたか（古い高さでの保存を防ぐ） */
let heights_fetched = false;
let heights_fetch_seq = 0;
const HEIGHTS_FETCH_FAILED_TEXT = '昇降部から取れないため保存できません';
/* ヨーの原点取りのセンサの下書き（`{on_raw, off_raw}`）と、開いたときに `GET /api/yaw_line` で入れた保存値 */
let yaw_line_draft = null;
let yaw_line_saved = null;

/**
 * 設定の検証（速度の 4 項目と上限）。`min ≦ init ≦ max` と絶対的な範囲を見る（protocol §3）。
 * 昇降の 2 軸は整数 [mm/s]（刻み 1）でないと落とす。
 * モータへの出力の上限は 10〜100 の整数で、欠けても通さない（protocol §3）。
 * @param {object} draft 4 項目の {min, max, init} とモータへの出力の上限の 1 値
 * @returns {{ok: boolean, errors: Array<{key: string, text: string}>}}
 */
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
      // 空欄や数値でないものは「数値を入れてください」で落とす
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
    // 昇降の 2 軸は整数 [mm/s]（刻み 1）。ピッチ・ヨーは小数も許す
    if ((axis.key === 'lift_up' || axis.key === 'lift_down')
        && fields.some((field) => !Number.isInteger(numbers[field]))) {
      errors.push({key: axis.key, text: `${axis.name}: 整数を入れてください`});
      continue;
    }
    const outside = fields.some(
      (field) => numbers[field] < axis.abs_low || numbers[field] > axis.abs_high
    );
    if (outside) {
      errors.push({
        key: axis.key,
        text: `${axis.name}: ${axis.abs_low}〜${axis.abs_high} ${axis.unit} の範囲にしてください`,
      });
    }
  }

  // モータへの出力の上限（1 値。protocol §3: 10〜100 の整数。欠けても通さない）
  const motorRaw = draft[SETTING_MOTOR.key];
  const motorValue = Number(motorRaw);
  if (motorRaw === '' || motorRaw === null || motorRaw === undefined || !isFinite(motorValue)) {
    errors.push({key: SETTING_MOTOR.key, text: `${SETTING_MOTOR.name}: 数値を入れてください`});
  } else if (!Number.isInteger(motorValue)) {
    errors.push({key: SETTING_MOTOR.key, text: `${SETTING_MOTOR.name}: 整数にしてください`});
  } else if (motorValue < SETTING_MOTOR.abs_low || motorValue > SETTING_MOTOR.abs_high) {
    errors.push({
      key: SETTING_MOTOR.key,
      text: `${SETTING_MOTOR.name}: ${SETTING_MOTOR.abs_low}〜${SETTING_MOTOR.abs_high} ${SETTING_MOTOR.unit} の整数にしてください`,
    });
  }
  return {ok: errors.length === 0, errors};
}

/**
 * 天井の区分の検証（`ceiling_standalone`・`ceiling_margin_mm`。どちらも欠けてもよい）。
 * 欠けたものは昇降部が対応していない欄として扱い、PUT にも載せない。
 */
function validateCeilingDraft(draft) {
  const errors = [];
  const standalone = draft ? draft[SETTING_CEILING.key] : undefined;
  if (standalone !== undefined && typeof standalone !== 'boolean') {
    errors.push({key: SETTING_CEILING.key, text: `${SETTING_CEILING.name}: 入り切りにしてください`});
  }
  const margin = draft ? draft[SETTING_CEILING_MARGIN.key] : undefined;
  if (margin !== undefined) {
    const marginValue = Number(margin);
    const m = SETTING_CEILING_MARGIN;
    if (margin === '' || margin === null || typeof margin === 'boolean' || !isFinite(marginValue)) {
      errors.push({key: m.key, text: `${m.name}: 数値を入れてください`});
    } else if (!Number.isInteger(marginValue)) {
      errors.push({key: m.key, text: `${m.name}: 整数にしてください`});
    } else if (marginValue < m.abs_low || marginValue > m.abs_high) {
      errors.push({key: m.key, text: `${m.name}: ${m.abs_low}〜${m.abs_high} ${m.unit} の整数にしてください`});
    }
  }
  return {ok: errors.length === 0, errors};
}

/** 上端でのカメラの高さの検証（0〜6000 の整数。欠けてもよい） */
function validateTopDraft(value) {
  const t = SETTING_TOP;
  if (value === undefined) return {ok: true, errors: []};
  const num = Number(value);
  if (value === '' || value === null || typeof value === 'boolean' || !isFinite(num)) {
    return {ok: false, errors: [{key: t.key, text: `${t.name}: 数値を入れてください`}]};
  }
  if (!Number.isInteger(num)) {
    return {ok: false, errors: [{key: t.key, text: `${t.name}: 整数にしてください`}]};
  }
  if (num < t.abs_low || num > t.abs_high) {
    return {ok: false, errors: [{key: t.key, text: `${t.name}: ${t.abs_low}〜${t.abs_high} ${t.unit} の整数にしてください`}]};
  }
  return {ok: true, errors: []};
}

/**
 * 高さの区分（下端・上端）の検証。差（上端 − 下端）は **両方の値があるときだけ** 100 mm 以上を見る
 * （片方だけなら昇降部の返事に従う。ui-th §4）。
 * @param {object} draft `{camera_base_mm, camera_top_mm}`（入力欄の文字列でも数でもよい）
 */
function validateHeightsDraft(draft) {
  const errors = [];
  const baseValue = draft ? draft[SETTING_BASE.key] : undefined;
  const topValue = draft ? draft[SETTING_TOP.key] : undefined;
  errors.push(...validateBaseDraft(baseValue).errors);
  errors.push(...validateTopDraft(topValue).errors);
  if (baseValue !== undefined && topValue !== undefined && errors.length === 0) {
    const diff = Number(topValue) - Number(baseValue);
    if (diff < TOP_DIFF_MIN_MM) {
      errors.push({
        key: SETTING_TOP.key,
        text: `${SETTING_TOP.name}: 下端から ${TOP_DIFF_MIN_MM} mm 以上（上端は下端から ${diff} mm）にしてください`,
      });
    }
  }
  return {ok: errors.length === 0, errors};
}

/** 上端の添え書き（対応していないとき・数でないとき・差のときの文言） */
function topDiffText(baseValue, topValue) {
  if (topValue === undefined) return '昇降部が対応していません';
  const diff = Number(topValue) - Number(baseValue);
  if (!isFinite(diff)) return '昇降部から取れない';
  return `上端は下端から ${diff} mm。${TOP_WARNING_TEXT}`;
}

/** 下端でのカメラの高さの検証（0〜5000 の整数。欠けてもよい） */
function validateBaseDraft(value) {
  const b = SETTING_BASE;
  if (value === undefined) return {ok: true, errors: []};
  const num = Number(value);
  if (value === '' || value === null || typeof value === 'boolean' || !isFinite(num)) {
    return {ok: false, errors: [{key: b.key, text: `${b.name}: 数値を入れてください`}]};
  }
  if (!Number.isInteger(num)) {
    return {ok: false, errors: [{key: b.key, text: `${b.name}: 整数にしてください`}]};
  }
  if (num < b.abs_low || num > b.abs_high) {
    return {ok: false, errors: [{key: b.key, text: `${b.name}: ${b.abs_low}〜${b.abs_high} ${b.unit} の整数にしてください`}]};
  }
  return {ok: true, errors: []};
}

/**
 * 理由の一覧を 1 行の文言にする。行を増やしても画面からはみ出さないようにまとめる。
 * @param {Array<{key: string, text: string}>} errors
 * @returns {string}
 */
function settingsErrorText(errors) {
  if (!errors || !errors.length) return '';
  const first = errors[0].text;
  return errors.length > 1 ? `${first}（ほか ${errors.length - 1} 件）` : first;
}

/* --- ヨーの原点取りのセンサ（spec Spec-ui.md §2.4。PUT /api/yaw_line と別画面の欄） --- */

/**
 * しきい値の下書きの検証。0〜1023 の整数・同じ値不可・保存値と同じも不可。
 * @param {object} draft `{on_raw, off_raw}`（入力欄の文字列でも数でもよい）
 * @param {object} [saved] 保存されている値（`GET /api/yaw_line` の結果）。無ければ保存値との比較はしない
 * @returns {{ok: boolean, errors: Array<{key: string, text: string}>}}
 */
function validateYawLineDraft(draft, saved) {
  const errors = [];
  const spec = SETTING_YAW_LINE;
  const fields = [
    {key: spec.onKey, name: spec.onName},
    {key: spec.offKey, name: spec.offName},
  ];
  const numbers = {};
  for (const field of fields) {
    const raw = draft ? draft[field.key] : undefined;
    const value = Number(raw);
    if (raw === '' || raw === null || raw === undefined || typeof raw === 'boolean' || !isFinite(value)) {
      errors.push({key: field.key, text: `${field.name}: 数値を入れてください`});
      continue;
    }
    if (!Number.isInteger(value)) {
      errors.push({key: field.key, text: `${field.name}: 整数にしてください`});
      continue;
    }
    if (value < spec.absLow || value > spec.absHigh) {
      errors.push({key: field.key, text: `${field.name}: ${spec.absLow}〜${spec.absHigh} の整数にしてください`});
      continue;
    }
    numbers[field.key] = value;
  }
  if (errors.length) return {ok: false, errors};
  const on = numbers[spec.onKey];
  const off = numbers[spec.offKey];
  if (on === off) {
    errors.push({
      key: spec.onKey,
      text: `${spec.onName}と${spec.offName}は同じにできません（センサの向きが決まらないので保存できません）`,
    });
  } else if (saved && Number(saved[spec.onKey]) === on && Number(saved[spec.offKey]) === off) {
    errors.push({key: spec.onKey, text: '今の保存値と同じです（変えてから保存してください）'});
  }
  return {ok: errors.length === 0, errors};
}

/** 下書きから `PUT /api/yaw_line` の本文を作る。 */
function buildYawLinePayload(draft) {
  return {
    on_raw: Number(draft.on_raw),
    off_raw: Number(draft.off_raw),
  };
}

/** いまのセンサの値の表示（`state.yaw_line_raw`）。読めないときは「—」。 */
function yawLineNowText(raw) {
  return typeof raw === 'number' && isFinite(raw) ? String(raw) : '—';
}

/** 白かどうかの表示（`state.yaw_line`）。読めないときは「読めない」。 */
function yawLineWhiteText(yawLine) {
  if (yawLine === true) return '白';
  if (yawLine === false) return '黒';
  return '読めない';
}

/* --- DOM --------------------------------------------------------------- */

/* 現在の設定（GET /api/settings の結果。app.js が持つ）を取得する。 */
function currentSettings() {
  return typeof current_settings !== 'undefined' ? current_settings : null;
}

/* 設定を下書きに起こす（速度・上限・天井・高さ） */
function initDraft(settings) {
  settings_draft = {};
  const src = settings || {};
  for (const axis of SETTING_AXES) {
    const current = src[axis.key] || {};
    settings_draft[axis.key] = {
      min: current.min === undefined ? '' : current.min,
      max: current.max === undefined ? '' : current.max,
      init: current.init === undefined ? '' : current.init,
    };
  }
  const motorCurrent = src[SETTING_MOTOR.key];
  settings_draft[SETTING_MOTOR.key] = motorCurrent === undefined ? '' : motorCurrent;
  const standaloneCurrent = src[SETTING_CEILING.key];
  if (typeof standaloneCurrent === 'boolean') settings_draft[SETTING_CEILING.key] = standaloneCurrent;
  const marginCurrent = src[SETTING_CEILING_MARGIN.key];
  if (typeof marginCurrent === 'number') settings_draft[SETTING_CEILING_MARGIN.key] = marginCurrent;
  const baseCurrent = src[SETTING_BASE.key];
  if (typeof baseCurrent === 'number') settings_draft[SETTING_BASE.key] = baseCurrent;
  const topCurrent = src[SETTING_TOP.key];
  if (typeof topCurrent === 'number') settings_draft[SETTING_TOP.key] = topCurrent;
}

/* 速度の区分の行（4 項目とモータへの出力の上限）を作る */
function buildSpeedTable() {
  const body = document.getElementById('stBody');
  if (!body) return;
  body.innerHTML = SETTING_AXES.map((axis) => {
    const cells = ['min', 'max', 'init']
      .map(
        (field) =>
          `<td><input type="number" inputmode="decimal" data-axis="${axis.key}"` +
          ` data-f="${field}" value="${settings_draft[axis.key][field]}"></td>`
      )
      .join('');
    return `<tr data-key="${axis.key}"><td>${axis.name}</td>${cells}<td>${axis.unit}</td></tr>`;
  }).join('') +
    `<tr data-key="${SETTING_MOTOR.key}"><td class="wrapcell">${SETTING_MOTOR.name}</td>` +
    `<td colspan="3"><input type="number" inputmode="decimal" data-axis="${SETTING_MOTOR.key}"` +
    ` value="${settings_draft[SETTING_MOTOR.key]}"></td><td>${SETTING_MOTOR.unit}</td></tr>`;
  body.querySelectorAll('input').forEach((input) => {
    input.addEventListener('input', () => {
      if (input.dataset.axis === SETTING_MOTOR.key) {
        settings_draft[SETTING_MOTOR.key] = input.value;
      } else {
        settings_draft[input.dataset.axis][input.dataset.f] = input.value;
      }
      validateSpeedInputs();
    });
  });
}

/* 速度の区分の検証結果を入力欄・理由・保存ボタンに反映する。保存できるかを返す。 */
function validateSpeedInputs() {
  const {errors} = validateSettingsDraft(settings_draft);
  const badKeys = {};
  for (const error of errors) badKeys[error.key] = true;

  for (const axis of SETTING_AXES) {
    const row = document.querySelector(`#stBody tr[data-key="${axis.key}"]`);
    if (!row) continue;
    const bad = !!badKeys[axis.key];
    row.querySelectorAll('input').forEach((input) => {
      input.classList.toggle('bad', bad);
    });
  }
  const motorRow = document.querySelector(`#stBody tr[data-key="${SETTING_MOTOR.key}"]`);
  if (motorRow) {
    motorRow.querySelectorAll('input').forEach((input) => {
      input.classList.toggle('bad', !!badKeys[SETTING_MOTOR.key]);
    });
  }
  document.getElementById('stErr').textContent = settingsErrorText(errors);
  document.getElementById('saveSpeed').disabled = errors.length > 0;
  return errors.length === 0;
}

/* 天井の区分の検証結果を入力欄・理由・保存ボタンに反映する。保存できるかを返す。 */
function validateCeilInputs() {
  const {errors} = validateCeilingDraft(settings_draft);
  const badKeys = {};
  for (const error of errors) badKeys[error.key] = true;
  const marginInput = document.getElementById('stMargin');
  if (marginInput) marginInput.classList.toggle('bad', !!badKeys[SETTING_CEILING_MARGIN.key]);
  const err = document.getElementById('stErr');
  if (err) err.textContent = settingsErrorText(errors);
  const save = document.getElementById('saveCeil');
  if (save) save.disabled = errors.length > 0;
  return errors.length === 0;
}

/* 高さの区分の検証結果を入力欄・理由・保存ボタンに反映する。保存できるかを返す。 */
function validateBaseInputs() {
  const {errors} = validateHeightsDraft(settings_draft);
  const badKeys = {};
  for (const error of errors) badKeys[error.key] = true;
  const input = document.getElementById('stBase');
  if (input) input.classList.toggle('bad', !!badKeys[SETTING_BASE.key]);
  const topInput = document.getElementById('stTop');
  if (topInput) topInput.classList.toggle('bad', !!badKeys[SETTING_TOP.key]);
  const topNote = document.getElementById('stTopNote');
  if (topNote) {
    topNote.textContent = topDiffText(
      settings_draft ? settings_draft[SETTING_BASE.key] : undefined,
      settings_draft ? settings_draft[SETTING_TOP.key] : undefined
    );
  }
  const err = document.getElementById('stErr');
  if (err) err.textContent = settingsErrorText(errors);
  const save = document.getElementById('saveBase');
  if (save) save.disabled = errors.length > 0 || !heights_fetched;
  return errors.length === 0 && heights_fetched;
}

/* 仮値で動作中のパラメータ（state.provisional）の説明文。読み取り専用。 */
function provisionalText(names) {
  const body = names && names.length ? names.join(' / ') : 'なし';
  return `仮値で動作中（実測で確定するまで。ここでは変えられない）: ${body}`;
}

/*
 * 設定が読めたときに呼ばれる（app.js の loadSettings から）。下書きと各区分の欄を現在の値にする。
 * `fresh` が真（取り直しの返事）でなければ高さの欄は無効のままにする
 * （取り直しの途中で利用者の編集を黙って上書きしないため）。
 */
function onSettingsLoaded(settings, fresh) {
  heights_fetched = fresh !== false;
  if (heights_fetched) {
    heights_fetch_seq += 1; // 取り直しの古い返事を無効にする
    const heightNote = document.getElementById('stHeightNote');
    if (heightNote) heightNote.textContent = '';
  }
  initDraft(settings);
  buildSpeedTable();
  const standalone = document.getElementById('stStandalone');
  const standaloneSupported = settings_draft[SETTING_CEILING.key] !== undefined;
  if (standalone) {
    standalone.checked = standaloneSupported ? settings_draft[SETTING_CEILING.key] : false;
    standalone.disabled = !standaloneSupported;
  }
  const margin = document.getElementById('stMargin');
  const marginSupported = settings_draft[SETTING_CEILING_MARGIN.key] !== undefined;
  if (margin) {
    margin.value = marginSupported ? String(settings_draft[SETTING_CEILING_MARGIN.key]) : '';
    margin.disabled = !marginSupported;
    if (!marginSupported) margin.placeholder = CEILING_UNSUPPORTED_TEXT;
  }
  const ceilNote = document.getElementById('stCeilNote');
  if (ceilNote) {
    ceilNote.textContent = standaloneSupported || marginSupported ? '' : CEILING_UNSUPPORTED_TEXT;
  }
  // 高さ（下端でのカメラの高さ）。取れないときは 2455 で表示し、「昇降部から取れない」と出す
  const baseInput = document.getElementById('stBase');
  const baseSupported = settings_draft[SETTING_BASE.key] !== undefined;
  if (baseInput) {
    baseInput.value = baseSupported ? String(settings_draft[SETTING_BASE.key]) : String(CAMERA_BASE_DEFAULT);
    baseInput.disabled = !baseSupported || !heights_fetched;
  }
  const baseNote = document.getElementById('stBaseNote');
  if (baseNote) baseNote.textContent = baseSupported ? '' : '昇降部から取れない';
  // 高さ（上端でのカメラの高さ）。取れないときは 3300 で表示し、「対応していません」と出す
  const topInput = document.getElementById('stTop');
  const topSupported = settings_draft[SETTING_TOP.key] !== undefined;
  if (topInput) {
    topInput.value = topSupported ? String(settings_draft[SETTING_TOP.key]) : String(CAMERA_TOP_DEFAULT);
    topInput.disabled = !topSupported || !heights_fetched;
  }
  const topNote = document.getElementById('stTopNote');
  if (topNote) topNote.textContent = topDiffText(settings_draft[SETTING_BASE.key], topSupported ? settings_draft[SETTING_TOP.key] : undefined);
  validateSpeedInputs();
  validateCeilInputs();
  validateBaseInputs();
}

/*
 * 設定画面を開くときに設定を取り直す。返事が来るまで「高さ」の欄と保存は無効
 * （別の画面が変えた上端を、開いたままの古い画面が下端だけ直して戻さないため）。
 * 失敗したら無効のまま理由を出す。速度スライダーの今の位置は変えない
 * （`storeSettings` は覚えるだけで、スライダーを初期値へ戻さない）。
 */
function refreshSettings() {
  const seq = ++heights_fetch_seq;
  heights_fetched = false;
  const baseInput = document.getElementById('stBase');
  if (baseInput) baseInput.disabled = true;
  const topInput = document.getElementById('stTop');
  if (topInput) topInput.disabled = true;
  const save = document.getElementById('saveBase');
  if (save) save.disabled = true;
  const note = document.getElementById('stHeightNote');
  if (note) note.textContent = '';
  fetch('/api/settings')
    .then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
    .then((body) => {
      if (seq !== heights_fetch_seq || !body || !body.settings) return;
      if (typeof storeSettings === 'function') storeSettings(body.settings);
      onSettingsLoaded(body.settings, true);
    })
    .catch(() => {
      if (seq !== heights_fetch_seq) return;
      heights_fetched = false;
      if (baseInput) baseInput.disabled = true;
      if (topInput) topInput.disabled = true;
      if (save) save.disabled = true;
      if (note) note.textContent = HEIGHTS_FETCH_FAILED_TEXT;
      validateBaseInputs();
    });
}

/* 設定画面を開く（画面の切り替えは app.js が行う） */
function showSettingsScreen() {
  const settings = currentSettings();
  if (settings) onSettingsLoaded(settings, false);
  refreshSettings();
  // ヨーの原点取りのセンサの欄（開いたときに GET で入れる）
  const ylOn = document.getElementById('ylOn');
  const ylOff = document.getElementById('ylOff');
  if (ylOn && ylOff) {
    yaw_line_draft = {on_raw: ylOn.value, off_raw: ylOff.value};
    validateYawLineInputs();
    loadYawLine();
  }
  if (typeof syncCtlInputs === 'function') syncCtlInputs();
}

/**
 * 下書きから `PUT /api/settings` の本文を作る。
 * `ceiling_standalone`・`ceiling_margin_mm`・`camera_base_mm`・`camera_top_mm` は
 * 下書きが値を持つときだけ載せる（対応していない昇降部へ送らない。昇降部は無ければ今の値を保つ）。
 * `options.heights === false` のときは両方の高さを載せない（速度・天井の保存では高さを変えない）。
 */
function buildSettingsPayload(draft, options) {
  const payload = {};
  for (const axis of SETTING_AXES) {
    const values = draft[axis.key];
    payload[axis.key] = {
      min: Number(values.min),
      max: Number(values.max),
      init: Number(values.init),
    };
  }
  payload[SETTING_MOTOR.key] = Number(draft[SETTING_MOTOR.key]);
  if (typeof draft[SETTING_CEILING.key] === 'boolean') {
    payload[SETTING_CEILING.key] = draft[SETTING_CEILING.key];
  }
  if (draft[SETTING_CEILING_MARGIN.key] !== undefined) {
    payload[SETTING_CEILING_MARGIN.key] = Number(draft[SETTING_CEILING_MARGIN.key]);
  }
  if (!options || options.heights !== false) {
    if (draft[SETTING_BASE.key] !== undefined) {
      payload[SETTING_BASE.key] = Number(draft[SETTING_BASE.key]);
    }
    if (draft[SETTING_TOP.key] !== undefined) {
      payload[SETTING_TOP.key] = Number(draft[SETTING_TOP.key]);
    }
  }
  return payload;
}

/* 保存する。検証に通らなければ PUT を送らない。400 のときはサーバーの理由をそのまま出す。 */
async function putSettingsPayload(payload, saveButton) {
  saveButton.disabled = true;
  try {
    const response = await fetch('/api/settings', {
      method: 'PUT',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    });
    if (response.status === 400) {
      const body = await response.json().catch(() => ({}));
      const reasons = Array.isArray(body.errors) ? body.errors : [];
      document.getElementById('stErr').textContent = reasons.length
        ? reasons.join(' / ')
        : '保存できません（理由が分かりませんでした）';
      return false;
    }
    if (response.status === 503) {
      document.getElementById('stErr').textContent = '昇降部に繋がらないため保存できません（何も保存していません）';
      return false;
    }
    if (!response.ok) {
      document.getElementById('stErr').textContent = '保存できません（サーバーのエラー）';
      return false;
    }
    const body = await response.json().catch(() => ({}));
    // 返事に無い項目（速度・天井の保存で載せなかった高さなど）は今の設定を保つ
    const saved = Object.assign({}, currentSettings() || {}, body.settings || payload);
    document.dispatchEvent(new CustomEvent('hve_settings_saved', {detail: saved}));
    const toast = document.getElementById('toast');
    if (toast) {
      toast.classList.add('show');
      setTimeout(() => toast.classList.remove('show'), 1500);
    }
    return true;
  } finally {
    saveButton.disabled = false;
    validateSpeedInputs();
    validateCeilInputs();
    validateBaseInputs();
  }
}

/* 速度の区分の保存（4 項目とモータへの出力の上限。今の設定に重ねて送る） */
async function saveSpeedPane() {
  if (!validateSpeedInputs()) return;
  const base = currentSettings() || {};
  const draft = Object.assign({}, base, settings_draft);
  const payload = buildSettingsPayload(draft, {heights: false});
  await putSettingsPayload(payload, document.getElementById('saveSpeed'));
}

/* 天井の区分の保存（今の設定に重ねて送る） */
async function saveCeilPane() {
  if (!validateCeilInputs()) return;
  const base = currentSettings() || {};
  const draft = Object.assign({}, base, settings_draft);
  const payload = buildSettingsPayload(draft, {heights: false});
  await putSettingsPayload(payload, document.getElementById('saveCeil'));
}

/* 高さの区分の保存（今の設定に重ねて送る） */
async function saveBasePane() {
  if (!validateBaseInputs()) return;
  const base = currentSettings() || {};
  const draft = Object.assign({}, base, settings_draft);
  const payload = buildSettingsPayload(draft);
  await putSettingsPayload(payload, document.getElementById('saveBase'));
}

/* --- ヨーの原点取りのセンサの欄の DOM --- */

/* 検証の結果を入力欄・理由・保存ボタンに反映する。保存できるかを返す。 */
function validateYawLineInputs() {
  const {errors} = validateYawLineDraft(yaw_line_draft, yaw_line_saved);
  const badKeys = {};
  for (const error of errors) badKeys[error.key] = true;
  const inputs = {
    [SETTING_YAW_LINE.onKey]: document.getElementById('ylOn'),
    [SETTING_YAW_LINE.offKey]: document.getElementById('ylOff'),
  };
  for (const key of Object.keys(inputs)) {
    const input = inputs[key];
    if (input) input.classList.toggle('bad', !!badKeys[key]);
  }
  const err = document.getElementById('ylErr');
  if (err) err.textContent = settingsErrorText(errors);
  const save = document.getElementById('ylSave');
  if (save) save.disabled = errors.length > 0;
  return errors.length === 0;
}

/** `state` から今の値と白かどうかを常に新しい値で出す（設定画面を開いている間に変わり続ける） */
function updateYawLineLive(state) {
  const now = document.getElementById('ylNow');
  const white = document.getElementById('ylWhite');
  if (now) now.textContent = yawLineNowText(state ? state.yaw_line_raw : null);
  if (white) white.textContent = yawLineWhiteText(state ? state.yaw_line : null);
}

/* 開いたときに `GET /api/yaw_line` で下書きと保存値を入れる。読めなかったら空のまま出す */
async function loadYawLine() {
  try {
    const response = await fetch('/api/yaw_line');
    if (!response.ok) return;
    const body = await response.json();
    yaw_line_saved = {on_raw: Number(body.on_raw), off_raw: Number(body.off_raw)};
    yaw_line_draft = {on_raw: body.on_raw, off_raw: body.off_raw};
    const on = document.getElementById('ylOn');
    const off = document.getElementById('ylOff');
    if (on) on.value = String(body.on_raw);
    if (off) off.value = String(body.off_raw);
    validateYawLineInputs();
  } catch (error) {
    /* 読めなかったときは空のまま出す（入力を直せば保存できる） */
  }
}

/* この欄だけの保存ボタン（`PUT /api/yaw_line`）。検証に通らなければ PUT を送らない */
async function saveYawLineOverlay() {
  if (!validateYawLineInputs()) return;
  const payload = buildYawLinePayload(yaw_line_draft);
  const save = document.getElementById('ylSave');
  save.disabled = true;
  try {
    const response = await fetch('/api/yaw_line', {
      method: 'PUT',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    });
    if (response.status === 400) {
      const body = await response.json().catch(() => ({}));
      const reasons = Array.isArray(body.errors) ? body.errors : [];
      const err = document.getElementById('ylErr');
      if (err) err.textContent = reasons.length
        ? reasons.join(' / ')
        : '保存できません（理由が分かりませんでした）';
      return;
    }
    if (!response.ok) {
      const err = document.getElementById('ylErr');
      if (err) err.textContent = '保存できません（サーバーのエラー）';
      return;
    }
    yaw_line_saved = {on_raw: payload.on_raw, off_raw: payload.off_raw};
    const err = document.getElementById('ylErr');
    if (err) err.textContent = '';
    document.dispatchEvent(new CustomEvent('hve_yaw_line_saved', {detail: payload}));
    const toast = document.getElementById('toast');
    if (toast) {
      toast.classList.add('show');
      setTimeout(() => toast.classList.remove('show'), 1500);
    }
  } finally {
    save.disabled = false;
    validateYawLineInputs();
  }
}

/* --- カメラの操作（端末ごと。localStorage。すぐ効く） --- */

/** 設定の「カメラの操作」区分の欄を、端末の設定の今の値に合わせる */
function syncCtlInputs() {
  const stick = document.getElementById('ctlStick');
  const pad = document.getElementById('ctlPad');
  const invert = document.getElementById('pitchInvert');
  if (stick) stick.checked = cam_control !== 'pad';
  if (pad) pad.checked = cam_control === 'pad';
  if (invert) invert.checked = pitch_invert === true;
}

/* --- 端末と接続の区分（state から常に更新） --- */

function updateConnPane(state) {
  const lift = state && state.lift ? state.lift : {};
  const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  set('cnClients', state ? `${state.clients} 台` : '—');
  const ui = Number(lift.ui_clients);
  set('cnLiftUi', isFinite(ui) ? `${ui} 台` : '—');
  set('cnOwner', ownerText(lift.owner, lift.owner_name, state ? state.modules : []));
  set('cnLiftIp', lift.lift_ip ? String(lift.lift_ip) : '—');
  const prov = state && state.provisional && state.provisional.length ? provisionalText(state.provisional) : 'なし';
  set('stProv', prov);
  // 単体の操作で天井を使わない理由（spec §2.2）を天井の区分に常に出す
  const reason = standaloneCeilingText(lift);
  const note = document.getElementById('stCeilNote');
  if (note) note.textContent = reason ? reason.text : (lift.owner === 'ui' || lift.owner === 'button' ? '単体の操作でも天井で止めます' : '');
}

/* --- 設定画面の組み立て（画面の切り替えは app.js が行う） --- */

function initSettingsScreen() {
  // 区分の切り替え
  document.querySelectorAll('#secList button[data-sec]').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('#secList button[data-sec]').forEach((x) => x.classList.toggle('on', x === button));
      document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('show', p.dataset.pane === button.dataset.sec));
    });
  });
  document.getElementById('saveSpeed').addEventListener('click', saveSpeedPane);
  document.getElementById('saveCeil').addEventListener('click', saveCeilPane);
  document.getElementById('saveBase').addEventListener('click', saveBasePane);

  const standalone = document.getElementById('stStandalone');
  if (standalone) {
    standalone.addEventListener('change', () => {
      if (settings_draft) settings_draft[SETTING_CEILING.key] = standalone.checked;
      validateCeilInputs();
    });
  }
  const margin = document.getElementById('stMargin');
  if (margin) {
    margin.addEventListener('input', () => {
      if (settings_draft) settings_draft[SETTING_CEILING_MARGIN.key] = margin.value;
      validateCeilInputs();
    });
  }
  const base = document.getElementById('stBase');
  if (base) {
    base.addEventListener('input', () => {
      if (settings_draft) settings_draft[SETTING_BASE.key] = base.value;
      validateBaseInputs();
    });
  }
  const top = document.getElementById('stTop');
  if (top) {
    top.addEventListener('input', () => {
      if (settings_draft) settings_draft[SETTING_TOP.key] = top.value;
      validateBaseInputs();
    });
  }

  // カメラの操作（端末ごと。保存ボタンは無い。すぐ効く）
  const stick = document.getElementById('ctlStick');
  const pad = document.getElementById('ctlPad');
  const invert = document.getElementById('pitchInvert');
  if (stick) stick.addEventListener('change', () => { if (typeof setCamControl === 'function') setCamControl('stick'); });
  if (pad) pad.addEventListener('change', () => { if (typeof setCamControl === 'function') setCamControl('pad'); });
  if (invert) invert.addEventListener('change', () => { if (typeof setPitchInvert === 'function') setPitchInvert(invert.checked); });

  // ヨーの原点取りのセンサの欄
  const ylOn = document.getElementById('ylOn');
  const ylOff = document.getElementById('ylOff');
  if (ylOn && ylOff) {
    ylOn.addEventListener('input', () => { yaw_line_draft = yaw_line_draft || {}; yaw_line_draft.on_raw = ylOn.value; validateYawLineInputs(); });
    ylOff.addEventListener('input', () => { yaw_line_draft = yaw_line_draft || {}; yaw_line_draft.off_raw = ylOff.value; validateYawLineInputs(); });
    document.getElementById('ylSave').addEventListener('click', saveYawLineOverlay);
  }
}

if (typeof document !== 'undefined') initSettingsScreen();

if (typeof module === 'object' && module !== null) {
  module.exports = {SETTING_AXES, SETTING_MOTOR, SETTING_CEILING, SETTING_CEILING_MARGIN, SETTING_BASE, SETTING_YAW_LINE, MOTOR_NOTE, CAMERA_BASE_DEFAULT, SETTING_TOP, CAMERA_TOP_DEFAULT, TOP_DIFF_MIN_MM, TOP_WARNING_TEXT, HEIGHTS_FETCH_FAILED_TEXT, buildSettingsPayload, buildYawLinePayload, validateSettingsDraft, validateCeilingDraft, validateBaseDraft, validateTopDraft, validateHeightsDraft, topDiffText, validateYawLineDraft, yawLineNowText, yawLineWhiteText, settingsErrorText, provisionalText, updateConnPane, syncCtlInputs, onSettingsLoaded, showSettingsScreen, refreshSettings};
}
