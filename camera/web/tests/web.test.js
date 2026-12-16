/* 画面（camera/web）の DOM に触れない部分を確かめる。Node の組み込みの試験だけを使う。
   使い方: node --test camera/web/tests/web.test.js
   ブラウザでの経路の試験は同じ置き場の browser_paths.js（Playwright）。 */
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const app = require('../app.js');
const settings = require('../settings.js');

test('送る hold は軸と速度だけを持つ（protocol §2.1）', () => {
  assert.deepEqual(app.holdMessage('lift_up', 40), {t: 'hold', axis: 'lift_up', speed: 40});
  assert.deepEqual(app.holdMessage('pitch_down', '12.5'), {t: 'hold', axis: 'pitch_down', speed: 12.5});
  assert.deepEqual(app.holdMessage('yaw_left', 0), {t: 'hold', axis: 'yaw_left', speed: 0});
});

test('lift_goto の JSON・速さ・送り止め（WP-CAM-17）', () => {
  assert.deepEqual(app.liftGotoMessage('k3f9a2', 'target', 1200, 80), {t: 'lift_goto', id: 'k3f9a2', mode: 'target', target_mm: 1200, speed: 80});
  assert.deepEqual(app.liftGotoMessage('p81c0d', 'bottom', null, 100), {t: 'lift_goto', id: 'p81c0d', mode: 'bottom', speed: 100});
  const speeds = {lift_up: 30, lift_down: 25, pitch: 10, yaw: 7};
  assert.equal(app.liftGotoSpeed('target', 1200, 800, speeds), 30); // 上へは上昇の速さ
  assert.equal(app.liftGotoSpeed('target', 500, 800, speeds), 25); // 下へは下降の速さ
  assert.equal(app.liftGotoSpeed('bottom', null, 800, speeds), 25);
  assert.equal(app.liftGotoFinished({id: 'a', status: 'MOVING'}, 'a'), false);
  assert.equal(app.liftGotoFinished({id: 'a', status: 'ARRIVED'}, 'a'), true);
  assert.equal(app.liftGotoFinished({id: 'a', status: 'NOT_ARRIVED'}, 'a'), true);
  assert.equal(app.liftGotoFinished({id: 'b', status: 'MOVING'}, 'a'), true); // 別の端末が取った
  assert.equal(app.liftGotoFinished(null, 'a'), true);
});

test('目標の高さへ・下端への停止理由の文言（WP-CAM-17）', () => {
  assert.deepEqual(app.reasonText('ARRIVED'), {cls: 'ok', text: '着きました'});
  assert.equal(app.reasonText('TARGET_RANGE').cls, 'ng');
  assert.equal(app.reasonText('PREEMPTED').cls, 'warn');
});

test('release と zoom の JSON', () => {
  assert.deepEqual(app.releaseMessage(), {t: 'release'});
  assert.deepEqual(app.zoomMessage(1.5), {t: 'zoom', level: 1.5});
  assert.deepEqual(app.zoomMessage('2'), {t: 'zoom', level: 2});
});

test('touch の JSON と省電力の重ね表示（DetailedDesign-power.md §6）', () => {
  assert.deepEqual(app.touchMessage(), {t: 'touch'});
  assert.equal(app.powerText({mode: 'saving'}), '省電力中です。操作すると戻ります。機体の無線が無くなると電源を切ります');
  assert.equal(app.powerText({mode: 'active'}), null);
  assert.equal(app.powerText(null), null);
  assert.equal(app.powerText(undefined), null); // 古いアプリ（state.power が無い）は何も出さない
  assert.equal(app.powerText({}), null);
});

test('yaw_rehome の JSON・ヨーの向き（原点の前は「—」で 0° と出さない）・持ち主の表示（WP-UI-06）・原点取りの表示（WP-UI-07）', () => {
  assert.deepEqual(app.viewResetMessage(), {t: 'view_reset'}); // 画面からは view_reset を送る（yaw_rehome は受け付けだけ残す）
  assert.equal(app.yawText(null), '—');
  assert.equal(app.yawText(undefined), '—'); // 古いアプリ（yaw_deg が無い）
  assert.equal(app.yawText(NaN), '—');
  assert.equal(app.yawText(0), '0.0°');      // 原点を合わせた直後の 0 は「機体の前」。null とは別
  assert.equal(app.yawText(-123.45), '-123.5°');
  assert.equal(app.busyText('画像認識で操作中'), '画像認識で操作中');
  assert.equal(app.busyText(null), null);
  assert.equal(app.busyText(''), null);
  assert.equal(app.busyText(undefined), null);
  // 原点取りの表示（spec §1.4・yaw-home §4）
  assert.equal(app.yawHomeText('SEARCHING'), '原点を探しています');
  assert.equal(app.yawHomeText('PAUSED'), '原点を探しています');
  assert.equal(app.yawHomeText('FAILED'), '原点が見つからない（取り直しで探し直す）');
  assert.notEqual(app.yawHomeText('FAILED'), app.yawHomeText('SEARCHING'));
  assert.equal(app.yawHomeText('NO_SENSOR'), '原点のセンサが読めない');
  assert.equal(app.yawHomeText('DONE'), null);
  assert.equal(app.yawHomeText(undefined), null); // 古いアプリ（yaw_home が無い）
  assert.equal(app.yawHomeText('UNKNOWN'), null);
  // 白線の状態と生の値（しきい値を実機で決めるため）
  assert.equal(app.yawLineText(true, 742), '白線 白 raw 742');
  assert.equal(app.yawLineText(false, 123), '白線 黒 raw 123');
  assert.equal(app.yawLineText(null, null), null);
  assert.equal(app.yawLineText(undefined, undefined), null);
});

test('「＋」「−」の 1 段は zoom_step の倍数で 1〜zoom_max に収まる', () => {
  assert.equal(app.zoomTarget(1, 0.5), 1.5);   // 開いた直後の「＋」は 1.5
  assert.equal(app.zoomTarget(1, -0.5), 1);    // 1 倍より小さくはならない
  assert.equal(app.zoomTarget(4, 0.5), 4);     // 上限以上にはならない
  assert.equal(app.zoomTarget(0.25, 0.5), 1);
  assert.equal(app.zoomTarget(2, 0), 2);        // 0 は「変わらない」
  assert.equal(app.zoomTarget(1.2, 0.5), 1.5);  // 段階にそろえる
  assert.equal(app.zoomTarget('x', 0.5), 1.5);  // 読めない値は 1 倍から数える
});

test('軸 → 送る速度。ピッチの上下とヨーの左右は同じ枠（spec §1）', () => {
  const speeds = {lift_up: 30, lift_down: 25, pitch: 10, yaw: 7};
  assert.equal(app.speedFor('lift_up', speeds), 30);
  assert.equal(app.speedFor('lift_down', speeds), 25);
  assert.equal(app.speedFor('pitch_up', speeds), 10);
  assert.equal(app.speedFor('pitch_down', speeds), 10);
  assert.equal(app.speedFor('yaw_left', speeds), 7);
  assert.equal(app.speedFor('yaw_right', speeds), 7);
  assert.equal(app.speedFor('unknown', speeds), 0);
  assert.equal(app.speedFor('lift_up', null), 0);
});

test('スライダーは範囲が下限〜上限、位置が初期値（spec §1）', () => {
  assert.deepEqual(app.sliderSpec({min: 10, max: 60, init: 30}, 1), {
    min: 10, max: 60, step: 1, value: 30,
  });
  assert.deepEqual(app.sliderSpec({min: 1, max: 30, init: 10}, 0.5), {
    min: 1, max: 30, step: 0.5, value: 10,
  });
  // 位置が上限（max）であってはいけない
  assert.equal(app.sliderSpec({min: 10, max: 60, init: 30}, 1).value, 30);
});

test('速度の数値の書式', () => {
  assert.equal(app.formatSpeed(30, '%'), '30 %');
  assert.equal(app.formatSpeed(29.6, '%'), '30 %');
  assert.equal(app.formatSpeed(40, 'mm/s'), '40 mm/s');
  assert.equal(app.formatSpeed(39.6, 'mm/s'), '40 mm/s');
  assert.equal(app.formatSpeed(10, 'deg/s'), '10.0 deg/s');
  assert.equal(app.formatSpeed(12.25, 'deg/s'), '12.3 deg/s');
});

test('映像の URL は宿主とポートだけから作る（倍率には依存しない）', () => {
  assert.equal(app.streamUrl('http:', 'hve-cam.local', 8080), 'http://hve-cam.local:8080/stream');
  // 拡大しても URL は変わらない（ブラウザ側で拡大しない。spec §1.5）
  assert.equal(app.streamUrl('http:', 'hve-cam.local', 8080), app.streamUrl('http:', 'hve-cam.local', 8080));
});

test('停止理由の文言（names §3 → 画面に出る日本語）', () => {
  assert.equal(app.reasonText('NONE'), null);
  assert.equal(app.reasonText('CMD_STOP'), null);
  assert.equal(app.reasonText(null), null);

  assert.deepEqual(app.reasonText('CEILING_NEAR'), {
    cls: 'ng', text: '天井が近いため上昇できません',
  });
  assert.equal(app.reasonText('CEILING_STALE').cls, 'ng');
  assert.equal(app.reasonText('HEIGHT_UNKNOWN').cls, 'ng');
  assert.equal(app.reasonText('LINK_LOST').cls, 'ng');
  assert.equal(app.reasonText('MAX_RUN').cls, 'warn');
  assert.equal(app.reasonText('TOP').text, '上端に達しました');
  assert.equal(app.reasonText('BOTTOM').text, '下端です');
  assert.equal(app.reasonText('HOLD_TIMEOUT').text, '操作が途絶えたため停止しました');
  assert.equal(app.reasonText('AXIS_LIMIT').text, '可動範囲の端です');
  // 昇降部が出す理由（CEILING・CMD_TIMEOUT）も文言を持つ
  assert.equal(app.reasonText('CEILING').cls, 'ng');
  assert.equal(app.reasonText('CMD_TIMEOUT').cls, 'warn');

  // 2026-10-15 の設計変更: ENCODER_STALL と HEIGHT_UNKNOWN の文言
  assert.deepEqual(app.reasonText('ENCODER_STALL'), {
    cls: 'warn', text: 'エンコーダが回らないため停止しました。反対方向へは動かせます',
  });
  assert.deepEqual(app.reasonText('HEIGHT_UNKNOWN'), {
    cls: 'ng', text: '高さが分からないため上昇できません。一度下端まで下げてください',
  });

  // 知らない理由は黙って隠さない（帯を出して名前も出す）
  const unknown = app.reasonText('SOMETHING_NEW');
  assert.equal(unknown.cls, 'warn');
  assert.match(unknown.text, /SOMETHING_NEW/);
});

test('IO_LOST・OWNER_GONE の文言（names §3）', () => {
  assert.deepEqual(app.reasonText('IO_LOST'), {
    cls: 'ng', text: 'Arduino から応答がありません。ヨー・ピッチ・天井の測定が使えません',
  });
  assert.deepEqual(app.reasonText('OWNER_GONE'), {
    cls: 'warn', text: '操作していた画面が閉じたため停止しました',
  });
  // 知らない理由の文言（「理由が分かりません」）に落ちていない
  assert.doesNotMatch(app.reasonText('IO_LOST').text, /分かりません/);
  assert.doesNotMatch(app.reasonText('OWNER_GONE').text, /分かりません/);
});

test('動いている間の表示は目標と測った速さ（brief §1）', () => {
  assert.equal(app.liftStateText({dir: 'up', speed: 40, speed_meas: 39}), '上昇中 40 mm/s（測定 39 mm/s）');
  assert.equal(app.liftStateText({dir: 'down', speed: 30, speed_meas: -30}), '下降中 30 mm/s（測定 -30 mm/s）');
  // speed_meas が無ければ目標だけ
  assert.equal(app.liftStateText({dir: 'up', speed: 40}), '上昇中 40 mm/s');
  assert.equal(app.liftStateText({dir: 'up', speed: 40, speed_meas: null}), '上昇中 40 mm/s');
  assert.equal(app.liftStateText({dir: 'stop', bottom: false}), '停止中');
  assert.equal(app.liftStateText({dir: 'stop', bottom: true}), '停止中・下端');
});

test('上端の検知: top_detect が true でなければ「上端が未設定（開発中）」', () => {
  assert.equal(app.topDetectText({top_detect: false}), '上端が未設定（開発中）');
  assert.equal(app.topDetectText({}), '上端が未設定（開発中）');   // 値が無いときも有効とは言わない
  assert.equal(app.topDetectText(null), '上端が未設定（開発中）');
  assert.equal(app.topDetectText({top_detect: true}), null);
});

test('持ち主・昇降部の画面の数・昇降部へのリンク', () => {
  assert.equal(app.ownerText('module'), '持ち主 カメラモジュール');
  assert.equal(app.ownerText('ui'), '持ち主 昇降部の画面');
  assert.equal(app.ownerText('button'), '持ち主 物理ボタン（点検）');
  assert.equal(app.ownerText(null), '持ち主 なし');
  // 複数の上部モジュール（protocol-modules §1.1）。自分（hve-cam）は今のまま
  assert.equal(app.ownerText('module', 'hve-cam', []), '持ち主 カメラモジュール');
  // 変異 5 の芯: 別の上部モジュールは名乗った busy_label を出す（名前の決め打ちを持たない）
  const mods = [
    {name: 'hve-cam', busy_label: null},
    {name: 'fk', busy_label: '測定操作中'},
    {name: 'ss', busy_label: '画像認識で操作中'},
    {name: 'xx', busy_label: null},
  ];
  assert.equal(app.ownerText('module', 'fk', mods), '持ち主 測定操作中');
  assert.equal(app.ownerText('module', 'ss', mods), '持ち主 画像認識で操作中');
  assert.equal(app.ownerText('module', 'xx', mods), '持ち主 xx', 'busy_label が無ければ名前');
  assert.equal(app.ownerText('module', 'fk', undefined), '持ち主 fk');
  assert.equal(app.ownerText('ui', null, mods), '持ち主 昇降部の画面');
  // 持ち主がアームの制御器（#4e の確認ダイアログはここには出さない）
  assert.equal(app.ownerText('arm', 'fk-arm', mods), '持ち主 アームの制御器');
  assert.equal(app.ownerText('arm', 'fk-arm', [{name: 'fk-arm', busy_label: '腕の測定中'}]), '持ち主 腕の測定中');
  assert.equal(app.ownerText('arm', 'fk-arm', [{name: 'fk-arm', busy_label: ''}]), '持ち主 アームの制御器');
  assert.equal(app.ownerText('arm', null, undefined), '持ち主 アームの制御器');
  assert.equal(app.buttonNoteText('button'), '物理ボタンで操作中（遠隔からは動かせません）');
  assert.equal(app.buttonNoteText('ui'), null);
  assert.equal(app.buttonNoteText('module'), null);
  assert.equal(app.buttonNoteText(null), null);
  assert.equal(app.liftUiText(2), '昇降部の画面 2');
  assert.equal(app.liftUiText(0), '昇降部の画面 0');
  assert.equal(app.liftUiText(undefined), '昇降部の画面 —');
  assert.deepEqual(app.liftLink('192.168.5.20'), {href: 'http://192.168.5.20/', text: '昇降部 192.168.5.20'});
  assert.equal(app.liftLink(null), null);
  assert.equal(app.liftLink(''), null);
  assert.equal(app.liftLink('a"><script>'), null); // 属性に入れる値なので変な文字は受けない
});

test('静止画の URL は宿主＝画面と同じ・ポート＝映像と同じ・パスは /snapshot（spec §1.5.1）', () => {
  assert.equal(app.snapshotUrl('http:', '192.168.5.10', 8080), 'http://192.168.5.10:8080/snapshot');
  assert.equal(app.snapshotUrl('http:', 'hve-cam.local', 8080), 'http://hve-cam.local:8080/snapshot');
});

test('天井のバッジは距離・値なし・範囲外を出す（spec Spec-safety.md §2 #3b）', () => {
  assert.deepEqual(app.ceilingText({mm: 1450, reason: 'NONE', ok: true}), {cls: '', text: '天井 1450 mm'});
  assert.deepEqual(app.ceilingText({mm: null, reason: 'CEILING_STALE', ok: false}), {cls: 'ng', text: '天井 値なし'});
  assert.deepEqual(app.ceilingText({mm: 120, reason: 'CEILING_NEAR', ok: false}), {cls: 'warn', text: '天井 120 mm'});
  assert.deepEqual(app.ceilingText({mm: null, reason: 'OUT_OF_RANGE', ok: true}), {cls: '', text: '天井 範囲外'});
  // 判定が無いとき（止まっている間）は自分で測った status で出す
  const own = (status, mm) => ({status, mm, ok: null, reason: null});
  assert.deepEqual(app.ceilingText(own('MEASURED', 2400)), {cls: '', text: '天井 2400 mm'});
  assert.deepEqual(app.ceilingText(own('TOO_NEAR', null)), {cls: 'warn', text: '天井 近すぎ'});
  assert.deepEqual(app.ceilingText(own('NO_ECHO', null)), {cls: '', text: '天井 範囲外'});
  assert.deepEqual(app.ceilingText(own('READ_ERROR', null)), {cls: 'ng', text: '天井 値なし'});
  assert.deepEqual(app.ceilingText({}), {cls: 'ng', text: '天井 値なし'});
});

test('高さの OSD は読めない値と値なしを区別する', () => {
  assert.equal(app.heightText({height_mm: 102, height_ok: true}), '高さ 102 mm');
  assert.equal(app.heightText({height_mm: 102, height_ok: false}), '高さ 読めない');
  assert.equal(app.heightText({height_mm: null, height_ok: true}), '高さ —');
});

test('ボタンを薄くする条件（昇降部と切断・天井の ok が false は上昇／下端は下降）', () => {
  const ok = {
    lift: {link: 'ok', bottom: false},
    ceiling: {mm: 2200, ok: true, reason: 'NONE'},
  };
  assert.equal(app.holdBlocked(ok, 'lift_up'), false);
  assert.equal(app.holdBlocked(ok, 'lift_down'), false);
  assert.equal(app.holdBlocked(ok, 'pitch_up'), false);

  const lost = {lift: {link: 'lost', bottom: false}, ceiling: {mm: 2200, ok: true, reason: 'NONE'}};
  assert.equal(app.holdBlocked(lost, 'lift_up'), true);
  assert.equal(app.holdBlocked(lost, 'lift_down'), false);

  const stale = {lift: {link: 'ok', bottom: false}, ceiling: {mm: 2200, ok: false, reason: 'CEILING_STALE'}};
  assert.equal(app.holdBlocked(stale, 'lift_up'), true);

  // 判定が無いだけ（止まっている間）では薄くしない。判定が ok:false のときだけ薄くする
  const idle = {lift: {link: 'ok', bottom: false}, ceiling: {status: 'MEASURED', mm: 2200, ok: null, reason: null}};
  assert.equal(app.holdBlocked(idle, 'lift_up'), false);
  assert.equal(app.holdBlocked({lift: {link: 'ok'}, ceiling: {ok: false, reason: 'LINK_LOST'}}, 'lift_up'), true);

  const bottom = {lift: {link: 'ok', bottom: true}, ceiling: {mm: 2200, ok: true, reason: 'NONE'}};
  assert.equal(app.holdBlocked(bottom, 'lift_down'), true);
  assert.equal(app.holdBlocked(bottom, 'lift_up'), false);
});

test('state が ui_state_timeout_ms 届かないとき「接続切れ」', () => {
  assert.equal(app.stateStale(null, 5000, 1000), true);
  assert.equal(app.stateStale(0, 1000, 1000), false);
  assert.equal(app.stateStale(0, 1001, 1000), true);
});

/* --- 設定画面（settings.js） --- */

const GOOD = {
  lift_up: {min: 10, max: 60, init: 30},
  lift_down: {min: 10, max: 60, init: 30},
  pitch: {min: 1, max: 30, init: 10},
  yaw: {min: 1, max: 30, init: 10},
  motor_max_pct: 50,
};

const withChange = (axis, field, value) => {
  const draft = JSON.parse(JSON.stringify(GOOD));
  draft[axis][field] = value;
  return draft;
};

const withMotor = (value) => {
  const draft = JSON.parse(JSON.stringify(GOOD));
  draft.motor_max_pct = value;
  return draft;
};

test('設定の検証は 4 項目＋上限が Save できる形を通す（spec §2）', () => {
  const result = settings.validateSettingsDraft(GOOD);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

test('モータへの出力の上限は 10〜100 の整数（spec §2.1）', () => {
  assert.equal(settings.validateSettingsDraft(withMotor(10)).ok, true);
  assert.equal(settings.validateSettingsDraft(withMotor(100)).ok, true);
  assert.equal(settings.validateSettingsDraft(withMotor(9)).ok, false);
  assert.equal(settings.validateSettingsDraft(withMotor(101)).ok, false);
  assert.equal(settings.validateSettingsDraft(withMotor('')).ok, false);
  assert.equal(settings.validateSettingsDraft(withMotor('abc')).ok, false);
  assert.equal(settings.validateSettingsDraft(withMotor(50.5)).ok, false);
  const missing = JSON.parse(JSON.stringify(GOOD));
  delete missing.motor_max_pct;
  assert.equal(settings.validateSettingsDraft(missing).ok, false);
  const over = settings.validateSettingsDraft(withMotor(101));
  assert.match(over.errors[0].text, /モータへの出力の上限/);
});

test('単体の操作でも天井で止める: 無くてもよい・あれば真偽値（spec §2.2）', () => {
  const withStandalone = (value) => Object.assign(JSON.parse(JSON.stringify(GOOD)), {ceiling_standalone: value});
  assert.equal(settings.validateCeilingDraft({}).ok, true); // 昇降部が対応していない
  assert.equal(settings.validateCeilingDraft(withStandalone(true)).ok, true);
  assert.equal(settings.validateCeilingDraft(withStandalone(false)).ok, true);
  assert.equal(settings.validateCeilingDraft(withStandalone('yes')).ok, false);
  assert.equal(settings.validateCeilingDraft(withStandalone(1)).ok, false);
});

test('PUT の本文は ceiling_standalone を、昇降部が対応しているときだけ載せる', () => {
  const draft = (extra) => Object.assign(JSON.parse(JSON.stringify(GOOD)), extra);
  assert.equal(settings.buildSettingsPayload(draft({ceiling_standalone: false})).ceiling_standalone, false);
  assert.equal(settings.buildSettingsPayload(draft({ceiling_standalone: true})).ceiling_standalone, true);
  assert.equal('ceiling_standalone' in settings.buildSettingsPayload(draft({})), false);
  assert.equal(settings.buildSettingsPayload(draft({})).motor_max_pct, 50);
});

test('天井の閾値: 無くてもよい・あれば 150〜3000 の整数（spec §2.3）', () => {
  const withMargin = (value) => Object.assign(JSON.parse(JSON.stringify(GOOD)), {ceiling_margin_mm: value});
  for (const ok of [150, 500, 3000, '500']) {
    assert.equal(settings.validateCeilingDraft(withMargin(ok)).ok, true, String(ok));
  }
  for (const bad of [149, 3001, 0, 500.5, '', null, 'abc', true]) {
    const result = settings.validateCeilingDraft(withMargin(bad));
    assert.equal(result.ok, false, String(bad));
    assert.equal(result.errors[0].key, 'ceiling_margin_mm');
  }
});

test('PUT の本文は ceiling_margin_mm を数にして、昇降部が対応しているときだけ載せる', () => {
  const draft = (extra) => Object.assign(JSON.parse(JSON.stringify(GOOD)), extra);
  assert.strictEqual(settings.buildSettingsPayload(draft({ceiling_margin_mm: 800})).ceiling_margin_mm, 800);
  assert.strictEqual(settings.buildSettingsPayload(draft({ceiling_margin_mm: '1200'})).ceiling_margin_mm, 1200);
  assert.equal('ceiling_margin_mm' in settings.buildSettingsPayload(draft({})), false);
});

test('ヨーの原点取りのセンサ: 0〜1023 の整数・同じ値不可・保存値と同じも不可（spec §2.4）', () => {
  const saved = {on_raw: 600, off_raw: 400};
  assert.equal(settings.validateYawLineDraft({on_raw: 600, off_raw: 400}).ok, true);
  assert.equal(settings.validateYawLineDraft({on_raw: 400, off_raw: 600}).ok, true); // 下がってもよい（向きで決まる）
  assert.equal(settings.validateYawLineDraft({on_raw: '700', off_raw: '300'}).ok, true);
  assert.equal(settings.validateYawLineDraft({on_raw: 0, off_raw: 1023}).ok, true);
  // 同じ値同士
  const same = settings.validateYawLineDraft({on_raw: 500, off_raw: 500});
  assert.equal(same.ok, false);
  assert.match(same.errors[0].text, /同じにできません/);
  // 保存値と同じ
  const unchanged = settings.validateYawLineDraft({on_raw: 600, off_raw: 400}, saved);
  assert.equal(unchanged.ok, false);
  assert.match(unchanged.errors[0].text, /今の保存値と同じ/);
  // 保存値と逆（向き違い）は違う値なので通る
  assert.equal(settings.validateYawLineDraft({on_raw: 400, off_raw: 600}, saved).ok, true);
  // 範囲外・小数・空欄・数値でない
  for (const bad of [{on_raw: -1, off_raw: 400}, {on_raw: 1024, off_raw: 400}, {on_raw: 600.5, off_raw: 400},
    {on_raw: '', off_raw: 400}, {on_raw: 'abc', off_raw: 400}, {on_raw: true, off_raw: 400}, {on_raw: 600, off_raw: 1024}]) {
    assert.equal(settings.validateYawLineDraft(bad).ok, false, JSON.stringify(bad));
  }
  const out = settings.validateYawLineDraft({on_raw: 1024, off_raw: 400});
  assert.match(out.errors[0].text, /0〜1023/);
  // PUT の本文は数にする
  assert.deepEqual(settings.buildYawLinePayload({on_raw: '700', off_raw: '300'}), {on_raw: 700, off_raw: 300});
});

test('ヨーの原点取りのセンサ: 今の値・白かの表示（state から常に更新する）', () => {
  assert.equal(settings.yawLineNowText(742), '742');
  assert.equal(settings.yawLineNowText(null), '—');
  assert.equal(settings.yawLineWhiteText(true), '白');
  assert.equal(settings.yawLineWhiteText(false), '黒');
  assert.equal(settings.yawLineWhiteText(null), '読めない');
});

test('単体の操作が持ち主で天井を使わないときだけ、その理由をバッジに出す', () => {
  const off = {owner: 'ui', ceiling_standalone: 'SETTING_OFF'};
  assert.deepEqual(app.standaloneCeilingText(off), {cls: 'warn', text: '天井: 使わない（設定が切）'});
  assert.deepEqual(
    app.standaloneCeilingText({owner: 'button', ceiling_standalone: 'NO_SOURCE'}),
    {cls: 'warn', text: '天井: 使わない（通信なし）'});
  assert.equal(app.standaloneCeilingText({owner: 'ui', ceiling_standalone: 'USE'}), null);
  assert.equal(app.standaloneCeilingText({owner: 'ui'}), null);
  assert.equal(app.standaloneCeilingText({owner: 'ui', ceiling_standalone: 'FOO'}), null);
  // 持ち主が上部モジュール・いない・アームのときは今のまま
  assert.equal(app.standaloneCeilingText({owner: 'module', ceiling_standalone: 'SETTING_OFF'}), null);
  assert.equal(app.standaloneCeilingText({owner: null, ceiling_standalone: 'SETTING_OFF'}), null);
  assert.equal(app.standaloneCeilingText({owner: 'arm', ceiling_standalone: 'NO_SOURCE'}), null);
  assert.equal(app.standaloneCeilingText(undefined), null);
});

test('下限 > 上限は保存できない', () => {
  const result = settings.validateSettingsDraft(withChange('lift_up', 'min', 70));
  assert.equal(result.ok, false);
  assert.match(result.errors[0].text, /上昇/);
  assert.match(result.errors[0].text, /下限 ≦ 初期値 ≦ 上限/);
});

test('初期値が上限を超える / 下限より小さい 것도保存できない', () => {
  assert.equal(settings.validateSettingsDraft(withChange('yaw', 'init', 31)).ok, false);
  assert.equal(settings.validateSettingsDraft(withChange('pitch', 'init', 0.5)).ok, false);
});

test('絶対的な範囲を外すのも保存できない（protocol §3）', () => {
  assert.equal(settings.validateSettingsDraft(withChange('lift_up', 'max', 256)).ok, false);
  assert.equal(settings.validateSettingsDraft(withChange('lift_up', 'min', -1)).ok, false);
  assert.equal(settings.validateSettingsDraft(withChange('pitch', 'max', 61)).ok, false);
  assert.equal(settings.validateSettingsDraft(withChange('pitch', 'init', 0)).ok, false);
});

test('昇降の設定項目は mm/s・0〜255・刻み 1（spec §1・§2）', () => {
  const axes = Object.fromEntries(settings.SETTING_AXES.map((a) => [a.key, a]));
  for (const key of ['lift_up', 'lift_down']) {
    assert.equal(axes[key].unit, 'mm/s');
    assert.equal(axes[key].abs_low, 0);
    assert.equal(axes[key].abs_high, 255);
    assert.equal(axes[key].step, 1);
  }
});

test('昇降の設定は mm/s・整数（brief §1）', () => {
  const axes = Object.fromEntries(settings.SETTING_AXES.map((a) => [a.key, a]));
  assert.equal(axes.lift_up.unit, 'mm/s');
  assert.equal(axes.lift_down.unit, 'mm/s');
  assert.equal(axes.lift_up.step, 1);
  // 整数でない昇降の値は保存できない。ピッチ・ヨーの小数は通す
  assert.equal(settings.validateSettingsDraft(withChange('lift_up', 'init', 30.5)).ok, false);
  assert.equal(settings.validateSettingsDraft(withChange('pitch', 'init', 10.5)).ok, true);
});

test('数値でない・空欄は保存できない', () => {
  assert.equal(settings.validateSettingsDraft(withChange('yaw', 'min', '')).ok, false);
  assert.equal(settings.validateSettingsDraft(withChange('yaw', 'min', 'abc')).ok, false);
  const missing = JSON.parse(JSON.stringify(GOOD));
  delete missing.yaw.init;
  assert.equal(settings.validateSettingsDraft(missing).ok, false);
});

test('理由の文言は 1 行にまとめる（画面からはみ出さない）', () => {
  assert.equal(settings.settingsErrorText([]), '');
  const many = settings.validateSettingsDraft({
    lift_up: {min: 70, max: 60, init: 30},
    lift_down: {min: 10, max: 5, init: 30},
    pitch: {min: 1, max: 30, init: 10},
    yaw: {min: 1, max: 30, init: 10},
    motor_max_pct: 50,
  });
  assert.equal(many.errors.length, 2);
  assert.equal(settings.settingsErrorText(many.errors), '上昇: 下限 ≦ 初期値 ≦ 上限 にしてください（ほか 1 件）');
});

test('確かめの失敗は 1 回では「映像がありません」を出さず、2 回続けて出す', () => {
  let r = app.probeOutcome(0, false);
  assert.deepEqual(r, {failures: 1, hide: false});
  r = app.probeOutcome(r.failures, false);
  assert.deepEqual(r, {failures: 2, hide: true});
  // 出したあとも失敗が続くあいだは出し続ける
  assert.equal(app.probeOutcome(r.failures, false).hide, true);
});

test('確かめが成功したら数え直す（間に成功が挟まれば 2 回の失敗は続かない）', () => {
  assert.deepEqual(app.probeOutcome(5, true), {failures: 0, hide: false});
  let r = app.probeOutcome(0, false);
  r = app.probeOutcome(r.failures, true);
  r = app.probeOutcome(r.failures, false);
  assert.deepEqual(r, {failures: 1, hide: false});
});

test('静止画のずらせる範囲は、拡大した大きさが枠を越えた分だけ（contain の余白を含む）', () => {
  // 枠 400×200・絵 100×100（contain で 200×200 になり、左右に余白）
  assert.deepEqual(app.snapPanLimit(1, 400, 200, 100, 100), {x: 0, y: 0});   // 1 倍はずれない
  assert.deepEqual(app.snapPanLimit(1.5, 400, 200, 100, 100), {x: 0, y: 50}); // 横は 300 < 400 でまだ余白
  assert.deepEqual(app.snapPanLimit(4, 400, 200, 100, 100), {x: 200, y: 300});
  // 枠いっぱいの絵（400×200）
  assert.deepEqual(app.snapPanLimit(2, 400, 200, 800, 400), {x: 200, y: 100});
  assert.deepEqual(app.snapPanLimit(1, 400, 200, 800, 400), {x: 0, y: 0});
  // 読めない値・絵が未読み込み（natural 0）はずれない
  assert.deepEqual(app.snapPanLimit(2, 400, 200, 0, 0), {x: 0, y: 0});
  assert.deepEqual(app.snapPanLimit('x', 400, 200, 800, 400), {x: 0, y: 0});
});

test('静止画のずれは範囲に収める（両側・読めない値は 0）', () => {
  const limit = {x: 200, y: 100};
  assert.deepEqual(app.clampPan(50, -30, limit), {x: 50, y: -30});
  assert.deepEqual(app.clampPan(999, -999, limit), {x: 200, y: -100});
  assert.deepEqual(app.clampPan(-201, 101, limit), {x: -200, y: 100});
  assert.deepEqual(app.clampPan(10, 10, {x: 0, y: 0}), {x: 0, y: 0});
  assert.deepEqual(app.clampPan('x', undefined, limit), {x: 0, y: 0});
});

test('測定機構の #4e（ARM_LINK）: 確認はここではできないと案内し、確認のボタンは出さない（WP-CAM-15）', () => {
  const r = app.reasonText('ARM_LINK');
  assert.equal(r.cls, 'ng');
  assert.equal(r.text, '測定機構と通信できません。昇降部の画面で確認してください');
  // 知らない理由の既定の文言に落ちていない
  assert.ok(!r.text.includes('理由が分かりません'));
  // 確認を送る部品を持たない（確認できるのは昇降部の画面だけ。spec Spec-ui §0.2）
  assert.equal(app.armConfirmMessage, undefined);
  assert.ok(!/arm_confirm/.test(fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8')));
  assert.ok(!/arm_confirm/.test(fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8')));
});

test('原点の前に腕が出ていても警告は出さない（2026-12-12。WP-CAM-15）', () => {
  // 腕の文言を作る部品を持たない（2026-12-12 ユーザー決定で表示をやめた）
  assert.equal(app.armText, undefined);
  assert.equal(app.armHomeText, undefined);
  const st = (extra) => Object.assign(
    {lift: {link: 'ok', top_detect: true, reason: 'NONE'}, ceiling: {status: 'MEASURED'}, reason: 'NONE'}, extra);
  assert.deepEqual(app.faultItems(st({arm: {link: true, out: true}, height_ok: false}), false, null), []);
  assert.deepEqual(app.faultItems(st({arm: {link: true, out: true}}), false, null), []);
  assert.deepEqual(app.faultItems(st({arm: {link: false, out: true}, height_ok: false}), false, null), []);
});

/* --- WP-UI-09: スティック・十字の look、端末ごとの設定、床からの高さ --- */

test('look と release_look と view_reset の JSON（ui-th §2・§3）', () => {
  assert.deepEqual(app.lookMessage(3.5, -1.2), {t: 'look', yaw_dps: 3.5, pitch_dps: -1.2});
  assert.deepEqual(app.lookMessage('4', 0), {t: 'look', yaw_dps: 4, pitch_dps: 0});
  assert.deepEqual(app.releaseLookMessage(), {t: 'release_look'});
  assert.deepEqual(app.viewResetMessage(), {t: 'view_reset'});
});

test('スティックの曲線は遊びの内側で 0、端でスライダーの速さ（変異 2 の芯）', () => {
  assert.equal(app.lookCurve(0), 0);
  assert.equal(app.lookCurve(0.12), 0); // 遊びの境界
  assert.equal(app.lookCurve(-0.1), 0); // 中央付近で動かない
  assert.equal(app.lookCurve(0.06), 0);
  assert.ok(app.lookCurve(0.5) > 0 && app.lookCurve(0.5) < 0.5); // 緩やかに上げる
  assert.equal(app.lookCurve(1), 1);
  assert.equal(app.lookCurve(5), 1); // 半径を超えたら半径に丸める
  assert.equal(app.lookCurve(-1), -1);
  assert.equal(app.lookCurve('x'), 0);
});

test('スティックの 2 軸の速さはスライダーの値を上限にし、ピッチ逆転で符号が返る（変異 3 の芯）', () => {
  assert.deepEqual(app.stickLook(-1, 0, 20, 10, false), {yaw_dps: 20, pitch_dps: 0}); // 左に倒すと左へ回る（yaw_dps は正が左）
  assert.deepEqual(app.stickLook(1, 0, 20, 10, false), {yaw_dps: -20, pitch_dps: 0}); // 右に倒すと右へ回る
  assert.deepEqual(app.stickLook(1, -1, 20, 10, false), {yaw_dps: -20, pitch_dps: 10}); // 斜め（右上）: ヨーは負・ピッチは正
  assert.deepEqual(app.stickLook(0, -1, 20, 10, false), {yaw_dps: 0, pitch_dps: 10}); // 上に倒すと上を向く
  assert.deepEqual(app.stickLook(0, -1, 20, 10, true), {yaw_dps: 0, pitch_dps: -10}); // 逆転
  assert.deepEqual(app.stickLook(0, 1, 20, 10, true), {yaw_dps: 0, pitch_dps: 10});
  assert.deepEqual(app.stickLook(0.05, 0, 20, 10, false), {yaw_dps: 0, pitch_dps: 0}); // 遊びの内側
});

test('十字の 1 軸の速さはスライダーの値で、もう一方は 0（yaw は正が左）', () => {
  assert.deepEqual(app.padLook('pitch_up', 20, 10, false), {yaw_dps: 0, pitch_dps: 10});
  assert.deepEqual(app.padLook('pitch_down', 20, 10, false), {yaw_dps: 0, pitch_dps: -10});
  assert.deepEqual(app.padLook('pitch_up', 20, 10, true), {yaw_dps: 0, pitch_dps: -10});
  assert.deepEqual(app.padLook('yaw_left', 20, 10, false), {yaw_dps: 20, pitch_dps: 0});
  assert.deepEqual(app.padLook('yaw_right', 20, 10, false), {yaw_dps: -20, pitch_dps: 0});
  assert.deepEqual(app.padLook('unknown', 20, 10, false), {yaw_dps: 0, pitch_dps: 0});
});

test('端末ごとの設定（localStorage）は読めないとき既定（ui-th §5）', () => {
  assert.equal(app.readCamControl({getItem: () => 'pad'}), 'pad');
  assert.equal(app.readCamControl({getItem: () => 'stick'}), 'stick');
  assert.equal(app.readCamControl({getItem: () => 'weird'}), 'stick');
  assert.equal(app.readCamControl(null), 'stick');
  assert.equal(app.readCamControl({getItem: () => { throw new Error('no'); }}), 'stick');
  assert.equal(app.readPitchInvert({getItem: () => '1'}), true);
  assert.equal(app.readPitchInvert({getItem: () => '0'}), false);
  assert.equal(app.readPitchInvert({getItem: () => null}), false);
  assert.equal(app.readPitchInvert(null), false);
  assert.equal(app.readPitchInvert({getItem: () => { throw new Error('no'); }}), false);
});

test('床からの高さは camera_base_mm + height_mm、読めなければ null（ui-th §4）', () => {
  assert.equal(app.floorHeightMm(1800, 500, true), 2300);
  assert.equal(app.floorHeightMm(1800, 0, true), 1800);
  assert.equal(app.floorHeightMm(1800, 500, false), null); // 原点の前
  assert.equal(app.floorHeightMm(1800, null, true), null);
  assert.equal(app.floorToTargetMm(2400, 1800), 600);
  assert.equal(app.floorToTargetMm(1800, 1800), 0);
  assert.deepEqual(app.gotoRangeMm(1800, 3000), {min: 1800, max: 3000}); // 第2引数は床からの camera_top_mm
  assert.deepEqual(app.gotoRangeMm(1800, null), {min: 1800, max: 2645}); // 上端が分からなければ下端 + 845（昇降部の画面と同じ）
  assert.deepEqual(app.gotoRangeMm(2455, undefined), {min: 2455, max: 3300});
  assert.equal(app.heightDisplayText(1800, {height_mm: 500, height_ok: true}), '2300<small>mm</small>');
  assert.equal(app.heightDisplayText(1800, {height_mm: 500, height_ok: false}), '読めない');
});

test('天井までと測った速さの表示', () => {
  assert.deepEqual(app.ceilGapText({ceiling: {mm: 2600}}, 500), {text: '2600 mm', warn: false});
  assert.deepEqual(app.ceilGapText({ceiling: {mm: 400}}, 500), {text: '400 mm', warn: true});
  assert.deepEqual(app.ceilGapText({ceiling: {mm: null}}, 500), {text: '測れない', warn: true});
  assert.equal(app.liftSpeedText({dir: 'up', speed_meas: 39}), '測った速さ 39 mm/s');
  assert.equal(app.liftSpeedText({dir: 'down', speed_meas: -30}), '測った速さ -30 mm/s');
  assert.equal(app.liftSpeedText({dir: 'stop', speed_meas: 0}), '');
  assert.equal(app.liftSpeedText({dir: 'up', speed_meas: null}), '');
  assert.equal(app.liftSpeedText({}), '');
});

test('状態の札は時系列の優先順に最初に当たったものを出す（ui-th §1.2）', () => {
  const lift = (extra) => ({lift: Object.assign({dir: 'stop'}, extra || {})});
  assert.deepEqual(app.statePillSpec(lift(), true, {}), {text: '状態不明', tone: 'warn'});
  assert.deepEqual(app.statePillSpec(lift({dir: 'up'}), true, {ownMoving: true, ownMode: 'target', selfPressing: true}), {text: '状態不明', tone: 'warn'});
  assert.deepEqual(app.statePillSpec(lift({dir: 'up'}), false, {ownMoving: true, ownMode: 'bottom', selfPressing: true}), {text: '下端へ移動中', tone: 'go'});
  assert.deepEqual(app.statePillSpec(lift({dir: 'up'}), false, {ownMoving: true, ownMode: 'target'}), {text: '目標の高さへ移動中', tone: 'go'});
  assert.deepEqual(app.statePillSpec(lift({dir: 'up'}), false, {selfPressing: true}), {text: '上昇中', tone: 'go'});
  assert.deepEqual(app.statePillSpec(lift({dir: 'down'}), false, {selfPressing: true}), {text: '下降中', tone: 'go'});
  assert.deepEqual(app.statePillSpec(lift({owner: 'button'}), false, {}), {text: '物理ボタンで操作中', tone: ''});
  assert.deepEqual(app.statePillSpec(lift({owner: 'ui'}), false, {}), {text: '昇降部の画面が操作中', tone: ''});
  assert.deepEqual(app.statePillSpec(
    {lift: {owner: 'module', owner_name: 'fk'}, modules: [{name: 'fk', busy_label: '測定操作中'}]}, false, {}),
    {text: '測定操作中', tone: ''});
  assert.deepEqual(app.statePillSpec(
    {lift: {owner: 'module', owner_name: 'hve-cam'}}, false, {}),
    {text: '別の端末が操作中', tone: ''});
  assert.deepEqual(app.statePillSpec({lift: {owner: 'module', owner_name: 'hve-cam'}}, false, {selfPressing: false}), {text: '別の端末が操作中', tone: ''});
  assert.deepEqual(app.statePillSpec({lift: {}, view_reset: {status: 'MOVING'}}, false, {}), {text: '視点を戻しています', tone: ''});
  assert.deepEqual(app.statePillSpec({lift: {}, power: {mode: 'saving'}}, false, {}), {text: '省電力中', tone: ''});
  assert.deepEqual(app.statePillSpec({lift: {}}, false, {}), {text: '', tone: ''}); // 止まっていれば出さない
});

test('下段は正常なら空で、異常は最初に当たった 1 つだけ（ui-th §1.2・変異 9 の芯）', () => {
  const ok = {lift: {link: 'ok', top_detect: true, reason: 'NONE'}, ceiling: {status: 'MEASURED', mm: 2600}, reason: 'NONE'};
  assert.deepEqual(app.faultItems(ok, false, null), []);
  const st = (extra) => Object.assign(JSON.parse(JSON.stringify(ok)), extra);
  assert.deepEqual(
    app.faultItems(st({lift: {link: 'lost', top_detect: true, reason: 'LINK_LOST'}, reason: 'LINK_LOST'}), false, null),
    [{cls: 'ab', text: '昇降部と切断', key: 'link'}]);
  assert.deepEqual(
    app.faultItems(st({reason: 'IO_LOST'}), false, null),
    [{cls: 'ab', text: 'Arduino 応答なし', key: 'io'}]);
  assert.deepEqual(
    app.faultItems(st({reason: 'ARM_LINK', lift: {link: 'ok', top_detect: true, reason: 'ARM_LINK'}}), false, null),
    [{cls: 'ab', text: '測定機構と通信できない', key: 'arm_link'}]);
  // 腕が出ていても（原点の前でも）下段に出さない（2026-12-12）
  assert.deepEqual(
    app.faultItems(st({lift: {link: 'ok', top_detect: true, reason: 'NONE', height_ok: false}, arm: {link: true, out: true}, height_ok: false}), false, null),
    []);
  assert.deepEqual(
    app.faultItems(st({arm: {link: true, out: true}}), false, null),
    []);
  assert.deepEqual(
    app.faultItems(st({ceiling: {status: 'READ_ERROR', mm: null}}), false, null),
    [{cls: 'ab', text: '天井の距離が測れない', key: 'ceiling'}]);
  assert.deepEqual(
    app.faultItems(st({yaw_home: 'FAILED'}), false, null),
    [{cls: 'ab', text: 'ヨーの原点が見つからない', key: 'yaw_failed'}]);
  assert.deepEqual(
    app.faultItems(st({yaw_home: 'NO_SENSOR'}), false, null),
    [{cls: 'ab', text: '原点のセンサが読めない', key: 'yaw_no_sensor'}]);
  // 上端の検知なしは異常と並べて出す（黄で 1 Hz 点滅）
  assert.deepEqual(
    app.faultItems(st({lift: {link: 'ok', top_detect: false, reason: 'NONE'}}), false, null),
    [{cls: 'ab blink', text: '上端の検知なし', key: 'top'}]);
  // 切断は最優先で赤
  assert.deepEqual(
    app.faultItems(ok, true, null)[0],
    {cls: 'em', text: 'カメラモジュールと切断', key: 'ws'});
  // 直近の異常は「ほかに異常が無いとき」だけ
  assert.deepEqual(
    app.faultItems(ok, false, {text: '昇降部と切断', atText: '12:34:56'}),
    [{cls: 'past', text: '直近の異常：昇降部と切断 12:34:56', key: 'recent'}]);
  assert.ok(!app.faultItems(st({reason: 'IO_LOST'}), false, {text: '昇降部と切断', atText: '12:34:56'})
    .some((i) => i.cls === 'past'), '異常がある間は直近を出さない');
});

test('直近の異常は異常が消えた瞬間に記録し、recent_fault_ms を過ぎたら消す', () => {
  const now = 1000000;
  const current = {cls: 'ab', text: '昇降部と切断', key: 'link'};
  let st = app.recentFaultStep({current: null, recent: null}, current, now);
  assert.equal(st.current.text, '昇降部と切断');
  assert.equal(st.recent, null); // 異常がある間は記録しない
  st = app.recentFaultStep(st, null, now + 1000);
  assert.equal(st.current, null);
  assert.equal(st.recent.text, '昇降部と切断');
  st = app.recentFaultStep(st, null, now + 1000 + 180000);
  assert.notEqual(st.recent, null); // 境界内
  st = app.recentFaultStep(st, null, now + 1000 + 180001);
  assert.equal(st.recent, null); // 過ぎたら消す
});

test('目標の高さへが押せるかの判定は入力欄の今の値で毎回計算する（ui-th §1.4・変異 7 の芯）', () => {
  const at = (extra) => ({
    lift: Object.assign({link: 'ok', height_ok: true, height_mm: 1200, bottom: false, owner: null, top_detect: true}, extra || {}),
    ceiling: {ok: true},
  });
  // 床から 2600＝下端から 800（上端が分からないときの上限 2645 の内側）。いまと同じは押せない
  assert.deepEqual(app.gotoReady(at(), false, 1800, null, '2600', 2600, false), {can: false, why: 'すでに目標の高さです'});
  // 下端にいても押せる（2026-12-04 の案モックアップの不具合）
  const bottom = at({height_mm: 0, bottom: true});
  const ready = app.gotoReady(bottom, false, 1800, null, '2400', 1800, false);
  assert.equal(ready.can, true, '下端でも押せる');
  // 範囲の外
  assert.deepEqual(app.gotoReady(at(), false, 1800, 3000, '1000', 3000, false).why, '目標は 1800〜3000 mm です');
  assert.equal(app.gotoReady(at(), false, 1800, 3000, '3100', 3000, false).can, false);
  assert.equal(app.gotoReady(at(), false, 1800, null, '99999', 3000, false).can, false); // 上端が分からなければ上限は下端 + 845
  assert.deepEqual(app.gotoReady(at(), false, 1800, null, '99999', 3000, false).why, '目標は 1800〜2645 mm です');
  // 変更後の値で再計算する（入力欄主体）
  assert.equal(app.gotoReady(at(), false, 1800, null, '100', 3000, false).can, false);
  assert.equal(app.gotoReady(at(), false, 1800, null, '3500', 3000, false).can, false); // 上限 2645 の外
  assert.equal(app.gotoReady(at(), false, 1800, null, '2600', 3000, false).can, true); // 上限の内側なら押せる
  // 移動中・切断・持ち主・高さが読めない
  assert.equal(app.gotoReady(at(), false, 1800, null, '3500', 3000, true).why, '移動中です');
  assert.equal(app.gotoReady(at(), true, 1800, null, '3500', 3000, false).why, 'カメラモジュールと切断');
  assert.equal(app.gotoReady(at({link: 'lost'}), false, 1800, null, '3500', 3000, false).why, '昇降部と切断');
  assert.equal(app.gotoReady(at({owner: 'ui'}), false, 1800, null, '3500', 3000, false).why, '昇降部の画面が操作中');
  assert.equal(app.gotoReady(at({owner: 'button'}), false, 1800, null, '3500', 3000, false).why, '物理ボタンで操作中');
  assert.equal(app.gotoReady(at({height_ok: false}), false, 1800, null, '3500', null, false).why, '高さが分かりません');
  assert.equal(app.gotoReady(at(), false, 1800, null, '', 3000, false).why, '目標を入れてください');
  assert.equal(app.gotoReady(at(), false, 1800, null, 'abc', 3000, false).why, '目標を入れてください');
  // 天井が近い（上昇側）は押せない。下降側は押せる
  const near = at();
  near.ceiling.ok = false;
  assert.equal(app.gotoReady(near, false, 1800, 4000, '3500', 3000, false).why, '天井が近いため上昇できません');
  assert.equal(app.gotoReady(near, false, 1800, null, '2500', 3000, false).can, true);
});

test('下端へと停止は自分の移動でだけ有効（変異 8 の芯）', () => {
  const at = (extra) => ({lift: Object.assign({link: 'ok', height_ok: true, height_mm: 1200, bottom: false, owner: null}, extra || {})});
  assert.equal(app.gotoBottomWhy(at(), false, false), '');
  assert.equal(app.gotoBottomWhy(at({bottom: true}), false, false), '下端です');
  assert.equal(app.gotoBottomWhy(at(), false, true), '移動中です');
  assert.equal(app.gotoBottomWhy(at(), true, false), 'カメラモジュールと切断');
  assert.equal(app.gotoBottomWhy(at({link: 'lost'}), false, false), '昇降部と切断');
});

/* --- 天井・高さの区分の検証（settings.js） --- */

test('天井の区分（validateCeilingDraft）: 欠けてもよい・あれば範囲', () => {
  assert.equal(settings.validateCeilingDraft({}).ok, true);
  assert.equal(settings.validateCeilingDraft({ceiling_standalone: true}).ok, true);
  assert.equal(settings.validateCeilingDraft({ceiling_standalone: false, ceiling_margin_mm: 500}).ok, true);
  assert.equal(settings.validateCeilingDraft({ceiling_standalone: 'yes'}).ok, false);
  assert.equal(settings.validateCeilingDraft({ceiling_margin_mm: 149}).ok, false);
  assert.equal(settings.validateCeilingDraft({ceiling_margin_mm: 3000}).ok, true);
  assert.equal(settings.validateCeilingDraft({ceiling_margin_mm: 500.5}).ok, false);
});

test('下端でのカメラの高さの検証（validateBaseDraft）', () => {
  assert.equal(settings.validateBaseDraft(undefined).ok, true);
  assert.equal(settings.validateBaseDraft(0).ok, true);
  assert.equal(settings.validateBaseDraft(1800).ok, true);
  assert.equal(settings.validateBaseDraft(5000).ok, true);
  assert.equal(settings.validateBaseDraft(-1).ok, false);
  assert.equal(settings.validateBaseDraft(5001).ok, false);
  assert.equal(settings.validateBaseDraft(1.5).ok, false);
  assert.equal(settings.validateBaseDraft('').ok, false);
  assert.equal(settings.validateBaseDraft('abc').ok, false);
});

test('PUT の本文は camera_base_mm を、昇降部が対応しているときだけ載せる', () => {
  const draft = (extra) => Object.assign(JSON.parse(JSON.stringify(GOOD)), extra);
  assert.strictEqual(settings.buildSettingsPayload(draft({camera_base_mm: 2000})).camera_base_mm, 2000);
  assert.strictEqual(settings.buildSettingsPayload(draft({camera_base_mm: '2100'})).camera_base_mm, 2100);
  assert.equal('camera_base_mm' in settings.buildSettingsPayload(draft({})), false);
});

/* --- 追加: camera_top_mm（WP-LIFT-27） --- */
test('上端でのカメラの高さの検証（validateTopDraft。0〜6000 の整数・欠けてもよい）', () => {
  assert.equal(settings.validateTopDraft(undefined).ok, true);
  assert.equal(settings.validateTopDraft(0).ok, true);
  assert.equal(settings.validateTopDraft(3300).ok, true);
  assert.equal(settings.validateTopDraft(6000).ok, true);
  assert.equal(settings.validateTopDraft(-1).ok, false);
  assert.equal(settings.validateTopDraft(6001).ok, false);
  assert.equal(settings.validateTopDraft(1.5).ok, false);
  assert.equal(settings.validateTopDraft('').ok, false);
  assert.equal(settings.validateTopDraft('abc').ok, false);
  assert.equal(settings.validateTopDraft(3300).errors.length, 0);
  assert.equal(settings.validateTopDraft(6001).errors[0].key, 'camera_top_mm');
});

test('高さの差は両方の値があるときだけ 100 以上を見る（validateHeightsDraft）', () => {
  // 差 99 は保存不可・差 100 は可
  const bad = settings.validateHeightsDraft({camera_base_mm: 2000, camera_top_mm: 2099});
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].key, 'camera_top_mm');
  assert.equal(settings.validateHeightsDraft({camera_base_mm: 2000, camera_top_mm: 2100}).ok, true);
  // 片方だけなら差は見ない（昇降部の返事に従う）
  assert.equal(settings.validateHeightsDraft({camera_top_mm: 1900}).ok, true);
  assert.equal(settings.validateHeightsDraft({camera_base_mm: 5000}).ok, true);
  assert.equal(settings.validateHeightsDraft({}).ok, true);
  assert.equal(settings.validateHeightsDraft(null).ok, true);
  // どちらかが壊れているときは差の誤りを足さない（個々の検証の誤りだけ）
  const broken = settings.validateHeightsDraft({camera_base_mm: 'x', camera_top_mm: 2099});
  assert.equal(broken.ok, false);
  assert.equal(broken.errors.length, 1);
  assert.equal(broken.errors[0].key, 'camera_base_mm');
});

test('上端の添え書きは差と警告を出す（topDiffText）', () => {
  assert.equal(settings.topDiffText(2455, 3300), '上端は下端から 845 mm。機械の上端より手前の値にする');
  assert.equal(settings.topDiffText(2455, undefined), '昇降部が対応していません');
});

test('PUT の本文は camera_top_mm を、昇降部が対応しているときだけ載せる', () => {
  const draft = (extra) => Object.assign(JSON.parse(JSON.stringify(GOOD)), extra);
  assert.strictEqual(settings.buildSettingsPayload(draft({camera_top_mm: 3500})).camera_top_mm, 3500);
  assert.equal('camera_top_mm' in settings.buildSettingsPayload(draft({})), false);
});

test('高さを落とす選択肢では速度・天井の保存が高さを載せない（heights: false）', () => {
  const draft = (extra) => Object.assign(
    JSON.parse(JSON.stringify(GOOD)), {camera_base_mm: 2455, camera_top_mm: 3300}, extra);
  const payload = settings.buildSettingsPayload(draft({}), {heights: false});
  assert.equal('camera_base_mm' in payload, false);
  assert.equal('camera_top_mm' in payload, false);
  assert.equal(payload.motor_max_pct, GOOD.motor_max_pct);
  // 高さの保存（既定）は両方を載せる
  const heights = settings.buildSettingsPayload(draft({}));
  assert.strictEqual(heights.camera_base_mm, 2455);
  assert.strictEqual(heights.camera_top_mm, 3300);
});

test('topMm は設定から床からの上端を取る（無ければ null）・満量は差（gaugeFullMm）', () => {
  assert.equal(app.topMm({camera_top_mm: 3300}), 3300);
  assert.equal(app.topMm({camera_top_mm: 0}), 0);
  assert.equal(app.topMm({}), null);
  assert.equal(app.topMm(null), null);
  assert.equal(app.topMm({camera_top_mm: 'x'}), null);
  assert.equal(app.gaugeFullMm(2455, 3300), 845);
  assert.equal(app.gaugeFullMm(1800, 3000), 1200);
  assert.equal(app.gaugeFullMm(1800, null), 845); // 上端が取れなければ従来の固定
  assert.equal(app.gaugeFullMm(1800, undefined), 845);
});

/* --- 追加: camera_base_mm = 0（範囲の内側の正しい値）を既定に化けない --- */
test('baseMm は 0 を既定に化けさせない（有限でないときだけ既定 2455。2026-12-07 に 1800 から）', () => {
  assert.equal(app.baseMm({camera_base_mm: 0}), 0);
  assert.equal(app.baseMm({camera_base_mm: 5000}), 5000);
  assert.equal(app.baseMm({camera_base_mm: 1800}), 1800);
  assert.equal(app.baseMm({}), 2455);
  assert.equal(app.baseMm(null), 2455);
  assert.equal(app.baseMm({camera_base_mm: 'x'}), 2455);
  assert.equal(app.baseMm({camera_base_mm: NaN}), 2455);
  assert.equal(app.baseMm({camera_base_mm: Infinity}), 2455);
});

test('base が 0 のとき床からの目標はそのまま target_mm で送る', () => {
  assert.equal(app.floorToTargetMm(500, 0), 500);
  assert.equal(app.floorToTargetMm(0, 0), 0);
  const at = (extra) => Object.assign({lift: {link: 'ok'}}, extra);
  // base 0・今 1200（床から）・入力 500 → 押せる（蔵の値でない）
  assert.equal(app.gotoReady(at(), false, 0, 2000, '500', 1200, false).can, true);
  // base 0・入力が今と同じ → 押せない（すでに目標）
  assert.deepEqual(app.gotoReady(at(), false, 0, 2000, '1200', 1200, false), {can: false, why: 'すでに目標の高さです'});
});

/* --- 追加: 下段の異常の三角の注意の印（黄の ab にだけ svg） --- */
test('faultBoxHtml は黄の ab・ab blink の頭に注意の svg を付ける（em・past には付けない）', () => {
  const html = app.faultBoxHtml([
    {cls: 'ab', text: '昇降部と切断'},
    {cls: 'ab blink', text: '上端の検知なし'},
    {cls: 'em', text: 'カメラモジュールと切断'},
    {cls: 'past', text: '直近の異常'},
  ]);
  const parts = html.split('</span>');
  assert.ok(parts[0].includes('<svg') && parts[0].includes('昇降部と切断'), 'ab に svg が付く');
  assert.ok(parts[1].includes('<svg') && parts[1].includes('上端の検知なし'), 'ab blink に svg が付く');
  assert.ok(!parts[2].includes('<svg') && parts[2].length > 0, 'em（切断の赤）に svg が付かない');
  assert.ok(!parts[3].includes('<svg') && parts[3].length > 0, 'past（直近）には付けない');
  assert.equal(app.faultBoxHtml([]), '');
  assert.equal(app.faultBoxHtml(null), '');
});

test('上端を床から 3300 mm にした値（2026-12-11）: 既定の下端でのカメラの高さ 2455・ゲージの満量は上端 845', () => {
  assert.equal(settings.CAMERA_BASE_DEFAULT, 2455);
  assert.equal(app.baseMm(null), 2455);
  assert.equal(app.lift_gauge_full_mm, 845);
});
