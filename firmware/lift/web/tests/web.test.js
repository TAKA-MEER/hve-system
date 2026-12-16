/* 昇降部の画面（firmware/lift/web）の DOM に触れない部分を確かめる。
   Node の組み込みの試験だけを使う。
   使い方: node firmware/lift/web/tests/web.test.js
   ブラウザでの経路の試験は同じ置き場の browser_paths.js（Playwright）。 */
const {test} = require('node:test');
const assert = require('node:assert/strict');

const app = require('../app.js');

test('送る hold は press・向き・速さだけを持つ（protocol §2.1）', () => {
  assert.deepEqual(app.holdMessage(3, 'up', 40), {t: 'hold', press: 3, dir: 'up', speed: 40});
  assert.deepEqual(app.holdMessage('4', 'down', '25'), {t: 'hold', press: 4, dir: 'down', speed: 25});
  // 画面（/ws/ui）の hold に天井は載せない（使うのは距離計を持つ上部モジュールだけ。§3.1）
  assert.ok(!('ceiling' in app.holdMessage(1, 'up', 30)));
  // 旧版の duty は送らない（duty だけの hold は昇降部が捨てる）
  assert.ok(!('duty' in app.holdMessage(1, 'up', 30)));
});

test('送る release は press だけを持つ（protocol §2.1）', () => {
  assert.deepEqual(app.releaseMessage(3), {t: 'release', press: 3});
  assert.deepEqual(app.releaseMessage('4'), {t: 'release', press: 4});
});

test('送る goto は press・目標・速さだけを持つ（protocol-modules §2.2。画面に天井は載せない）', () => {
  assert.deepEqual(app.gotoMessage(5, 1200, 40), {t: 'goto', press: 5, target_mm: 1200, speed: 40});
  assert.deepEqual(app.gotoMessage('6', '300', '25'), {t: 'goto', press: 6, target_mm: 300, speed: 25});
  assert.ok(!('ceiling' in app.gotoMessage(1, 100, 10)));
});

test('目標の高さへの速さは目標の向きのスライダーの値（spec §1.7）', () => {
  const speeds = {up: 100, down: 40};
  assert.equal(app.gotoSpeed(1200, 800, speeds), 100); // 上なら上昇のスライダー
  assert.equal(app.gotoSpeed(300, 800, speeds), 40);  // 下なら下降のスライダー
  assert.equal(app.gotoSpeed(800, 800, speeds), 100); // 同じ高さは上昇の値（昇降部は着いたとみなす）
});

test('目標の高さへは、自分の goto が MOVING 以外になったら終わる（§4.1）', () => {
  const st = (got) => ({goto: got});
  assert.equal(app.gotoFinished(st({press: 3, target_mm: 1200, status: 'MOVING'}), 3, 1200), false);
  assert.equal(app.gotoFinished(st({press: 3, target_mm: 1200, status: 'ARRIVED'}), 3, 1200), true);
  assert.equal(app.gotoFinished(st({press: 3, target_mm: 1200, status: 'NOT_ARRIVED'}), 3, 1200), true);
  // 別の press・別の目標は自分のものではない。無い・欠けているときも終わらない
  assert.equal(app.gotoFinished(st({press: 4, target_mm: 1200, status: 'ARRIVED'}), 3, 1200), false);
  assert.equal(app.gotoFinished(st({press: 3, target_mm: 900, status: 'ARRIVED'}), 3, 1200), false);
  assert.equal(app.gotoFinished(st(null), 3, 1200), false);
  assert.equal(app.gotoFinished(null, 3, 1200), false);
});

test('下端へは着いたら・猶予後に止まったら・取られたら終わる（§4.1）', () => {
  const GRACE = app.ui_goto_grace_ms;
  assert.equal(GRACE, 1000);
  const st = (over) => ({bottom: false, dir: 'down', owner: 'ui', reason: 'NONE', ...over});
  // 下端に着いたらすぐ終わる（猶予の前でも）
  assert.deepEqual(app.bottomFinished(st({bottom: true}), 0, 100, 0, GRACE), {finished: true, streak: 0});
  // 猶予の間は止まって見えても終わらない（動き出しの遅れを見誤らない）
  assert.deepEqual(app.bottomFinished(st({dir: 'stop'}), 0, GRACE - 1, 0, GRACE), {finished: false, streak: 0});
  // 猶予後に `stop` を 2 回続けて見たら終わる。回し途中なら数え直す
  assert.deepEqual(app.bottomFinished(st({dir: 'stop'}), 0, GRACE, 1, GRACE), {finished: true, streak: 2});
  assert.deepEqual(app.bottomFinished(st({dir: 'stop'}), 0, GRACE, 0, GRACE), {finished: false, streak: 1});
  assert.deepEqual(app.bottomFinished(st({dir: 'down'}), 0, GRACE, 7, GRACE), {finished: false, streak: 0});
  // 猶予後に持ち主が `ui` でない（取って代わられた）ならすぐ終わる
  assert.deepEqual(app.bottomFinished(st({dir: 'stop', owner: 'module'}), 0, GRACE, 0, GRACE), {finished: true, streak: 0});
  assert.deepEqual(app.bottomFinished(st({owner: null}), 0, GRACE + 500, 5, GRACE), {finished: true, streak: 5});
  // 状態が無いときは終わらない（送り続け）
  assert.deepEqual(app.bottomFinished(null, 0, GRACE + 500, 0, GRACE), {finished: false, streak: 0});
});

test('止めた理由に着いた・目標は範囲外・取って代わられたの文言を追加する（WP-LIFTUI-07）', () => {
  assert.deepEqual(app.reasonText('ARRIVED'), {cls: 'ok', text: '着きました'});
  assert.equal(app.reasonText('TARGET_RANGE').cls, 'warn');
  assert.equal(app.reasonText('PREEMPTED').cls, 'warn');
});

test('press は押し始め（違う向き・up と down の入れ替え）だけ増やす（§3.3）', () => {
  assert.equal(app.isNewPress('stop', 'up'), true);    // 押し始め
  assert.equal(app.isNewPress('stop', 'down'), true);  // 押し始め
  assert.equal(app.isNewPress('up', 'down'), true);    // 入れ替え
  assert.equal(app.isNewPress('down', 'up'), true);    // 入れ替え
  assert.equal(app.isNewPress('up', 'up'), false);     // 押し続けは増やさない
  assert.equal(app.isNewPress('down', 'down'), false); // 押し続けは増やさない
  assert.equal(app.isNewPress('up', 'stop'), false);    // 離すときは増やさない
});

test('スライダーは範囲が下限〜上限、位置が初期値（spec §1）', () => {
  assert.deepEqual(app.sliderSpec({min: 10, max: 60, init: 30}, 1), {
    min: 10, max: 60, step: 1, value: 30,
  });
  // 位置が上限（max）であってはいけない
  assert.equal(app.sliderSpec({min: 10, max: 60, init: 30}, 1).value, 30);
});

test('速度の数値の書式（昇降は実際の速さ [mm/s] の整数）', () => {
  assert.equal(app.formatSpeed(30), '30 mm/s');
  assert.equal(app.formatSpeed(29.6), '30 mm/s');
  assert.equal(app.formatSpeed('25'), '25 mm/s');
});

test('速度の設定項目は mm/s・0〜255・刻み 1（spec §1・§2）', () => {
  assert.deepEqual(app.SETTING_AXES.map((a) => a.key), ['lift_up', 'lift_down']);
  for (const axis of app.SETTING_AXES) {
    assert.equal(axis.unit, 'mm/s');
    assert.equal(axis.abs_low, 0);
    assert.equal(axis.abs_high, 255);
    assert.equal(axis.step, 1);
  }
});

test('停止理由の文言（names §3 → 画面に出る日本語）', () => {
  assert.equal(app.reasonText('NONE'), null);
  assert.equal(app.reasonText('CMD_STOP'), null);
  assert.equal(app.reasonText(null), null);

  assert.deepEqual(app.reasonText('CEILING_NEAR'), {
    cls: 'ng', text: '天井が近いため上昇できません',
  });
  assert.equal(app.reasonText('CEILING_STALE').cls, 'ng');
  assert.deepEqual(app.reasonText('HEIGHT_UNKNOWN'), {
    cls: 'ng', text: '高さが分からないため上昇できません。一度下端まで下げてください',
  });
  assert.deepEqual(app.reasonText('ENCODER_STALL'), {
    cls: 'warn', text: 'エンコーダが回らないため停止しました。反対方向へは動かせます',
  });
  assert.equal(app.reasonText('BOTTOM').text, '下端です');
  assert.equal(app.reasonText('MAX_RUN').cls, 'warn');
  assert.equal(app.reasonText('TOP').text, '上端に達しました');
  assert.equal(app.reasonText('CMD_TIMEOUT').text, '操作が途絶えたため停止しました');
  assert.equal(app.reasonText('OWNER_GONE').cls, 'warn');

  // 知らない理由は黙って隠さない（帯を出して名前も出す）
  const unknown = app.reasonText('SOMETHING_NEW');
  assert.equal(unknown.cls, 'warn');
  assert.match(unknown.text, /SOMETHING_NEW/);
});

test('天井のバッジは距離・値なし・範囲外を出す（#3b）', () => {
  assert.deepEqual(app.ceilingText({mm: 1450, reason: 'NONE', ok: true}), {cls: '', text: '天井 1450 mm'});
  assert.deepEqual(app.ceilingText({mm: null, reason: 'CEILING_STALE', ok: false}), {cls: 'ng', text: '天井 値なし'});
  assert.deepEqual(app.ceilingText({status: 'MISSING', reason: 'CEILING_STALE', ok: false}), {cls: 'ng', text: '天井 値なし'});
  assert.deepEqual(app.ceilingText({mm: 120, reason: 'CEILING_NEAR', ok: false}), {cls: 'warn', text: '天井 120 mm'});
  assert.deepEqual(app.ceilingText({mm: null, reason: 'OUT_OF_RANGE', ok: true}), {cls: '', text: '天井 範囲外'});
  // 持ち主がいないとき（ceiling が null）は「—」（値なしの異常と区別する）
  assert.deepEqual(app.ceilingText(null), {cls: '', text: '天井 —'});
});

test('天井のバッジは単体の操作で使わない理由を出す（Spec-ui §2.2・WP-LIFTUI-04）', () => {
  const idle = (standalone) => ({used: false, from: null, status: null, mm: null, age_ms: null,
    ok: null, reason: null, standalone});
  // 持ち主なし・画面・物理ボタンで、理由を文言にする
  for (const owner of [null, undefined, 'ui', 'button']) {
    assert.deepEqual(app.ceilingText(idle('SETTING_OFF'), owner),
      {cls: 'warn', text: '天井: 使わない（設定が切）'});
    assert.deepEqual(app.ceilingText(idle('NO_SOURCE'), owner),
      {cls: 'warn', text: '天井: 使わない（通信なし）'});
  }
  // 値があっても使っていない（used が偽）なら理由を優先する
  assert.deepEqual(app.ceilingText({used: false, status: 'MEASURED', mm: 1450, reason: 'NONE', ok: true,
    standalone: 'NO_SOURCE'}, null), {cls: 'warn', text: '天井: 使わない（通信なし）'});
  // 使っている（USE・used が真）なら距離をそのまま出す
  assert.deepEqual(app.ceilingText({used: true, status: 'MEASURED', mm: 1450, reason: 'NONE', ok: true,
    standalone: 'USE'}, 'ui'), {cls: '', text: '天井 1450 mm'});
  // 値が無く standalone が USE のときは「—」（値なしの異常にしない）
  assert.deepEqual(app.ceilingText(idle('USE'), null), {cls: '', text: '天井 —'});
  // 上部モジュールが持ち主のときは設定を見ない（上部モジュールからの命令には効かない）
  assert.deepEqual(app.ceilingText({used: true, status: 'MEASURED', mm: 300, reason: 'CEILING_NEAR',
    ok: false, standalone: 'SETTING_OFF'}, 'module'), {cls: 'warn', text: '天井 300 mm'});
  // standalone の無い古い昇降部の state は今までどおり
  assert.deepEqual(app.ceilingText({mm: 1450, reason: 'NONE', ok: true}, 'ui'), {cls: '', text: '天井 1450 mm'});
});

test('設定の ceiling_standalone は真偽値だけ通し、欠けていてもよい', () => {
  assert.equal(app.SETTING_CEILING.key, 'ceiling_standalone');
  assert.equal(app.validateSettingsDraft({...GOOD, ceiling_standalone: true}).ok, true);
  assert.equal(app.validateSettingsDraft({...GOOD, ceiling_standalone: false}).ok, true);
  assert.equal(app.validateSettingsDraft(GOOD).ok, true);
  for (const bad of ['true', 1, 0, null]) {
    assert.equal(app.validateSettingsDraft({...GOOD, ceiling_standalone: bad}).ok, false);
  }
});

test('設定の ceiling_margin_mm は 150〜3000 の整数だけ通し、欠けていてもよい', () => {
  assert.equal(app.SETTING_CEILING_MARGIN.key, 'ceiling_margin_mm');
  assert.equal(app.validateSettingsDraft(GOOD).ok, true);
  for (const good of [150, 500, 3000, '150', '3000', '1000']) {
    assert.equal(app.validateSettingsDraft({...GOOD, ceiling_margin_mm: good}).ok, true, String(good));
  }
  for (const bad of [149, 3001, 0, -1, 500.5, '500.5', '', null, 'abc', true, '149', '3001']) {
    const result = app.validateSettingsDraft({...GOOD, ceiling_margin_mm: bad});
    assert.equal(result.ok, false, String(bad));
    assert.equal(result.errors[0].key, 'ceiling_margin_mm');
  }
});

test('高さは読めない値と値なしを区別する', () => {
  assert.equal(app.heightText(102, true), '高さ 102 mm');
  assert.equal(app.heightText(102, false), '高さ 読めない');
  assert.equal(app.heightText(null, true), '高さ —');
});

test('動いている間の表示は目標と測った速さ（§1）', () => {
  assert.equal(app.moveText('up', 40, 39, false), '上昇中 40 mm/s（測定 39 mm/s）');
  assert.equal(app.moveText('down', 40, 39, false), '下降中 40 mm/s（測定 39 mm/s）');
  // 測った速さが無ければ目標だけ
  assert.equal(app.moveText('up', 40, null, false), '上昇中 40 mm/s');
  assert.equal(app.moveText('up', 40, undefined, false), '上昇中 40 mm/s');
  assert.equal(app.moveText('down', 30, null, false), '下降中 30 mm/s');
  assert.equal(app.moveText('stop', 0, 0, false), '停止中');
  assert.equal(app.moveText('stop', 0, 0, true), '停止中・下端');
});

test('持ち主の文言（最後の操作が勝つことを気づけるように出す。§1.6）', () => {
  assert.equal(app.ownerText('ui'), 'この画面');
  // 名前を決め打ちせず、名乗った busy_label → owner_name の順に出す
  assert.equal(app.ownerText('module', 'fk', '測定操作中'), '測定操作中');
  assert.equal(app.ownerText('module', 'fk', null), 'fk');
  assert.equal(app.ownerText('module', null, null), '上部モジュール');
  assert.equal(app.ownerText('button'), '物理ボタン（点検）');
  assert.equal(app.ownerText('arm'), 'アームの制御器');
  assert.equal(app.ownerText(null), 'なし');
  assert.equal(app.buttonNoteText('button'), '物理ボタンで操作中（遠隔からは動かせません）');
  assert.equal(app.buttonNoteText('ui'), null);
  assert.equal(app.buttonNoteText('module'), null);
  assert.equal(app.buttonNoteText(null), null);
});

test('持ち主の busy_label は state.modules から名前で引く（§1.6）', () => {
  const modules = [
    {name: 'hve-cam', operator: 'human', busy_label: null},
    {name: 'fk', operator: 'auto', busy_label: '測定操作中'},
  ];
  assert.equal(app.ownerBusyLabel(modules, 'fk'), '測定操作中');
  assert.equal(app.ownerBusyLabel(modules, 'hve-cam'), null);
  assert.equal(app.ownerBusyLabel(modules, 'ss'), null);
  assert.equal(app.ownerBusyLabel(null, 'fk'), null);
});

test('繋がっている上部モジュールの一覧（名前・IP・人か自動か）', () => {
  assert.equal(app.modulesText([]), '未接続');
  assert.equal(app.modulesText(null), '未接続');
  const line = app.modulesText([
    {name: 'hve-cam', ip: '192.168.5.23', operator: 'human', role: 'control', ceiling_sensor: true},
    {name: 'fk', ip: '192.168.5.10', operator: 'auto', role: 'control', ceiling_sensor: false},
    {name: 'ss', ip: null, operator: 'auto', role: 'observe', ceiling_sensor: false},
  ]);
  for (const want of ['hve-cam', '192.168.5.23', 'fk', '192.168.5.10', 'ss', '人', '自動', '状態のみ', '距離計あり']) {
    assert.ok(line.includes(want), `${want} が一覧に無い（${line}）`);
  }
  // 1 つだけにしない（3 つ並べる）
  assert.equal(line.split('、').length, 3);
});

test('確認ダイアログは arm.confirm が整数のときだけ出し、その番号を返す（protocol-arm §7）', () => {
  assert.deepEqual(app.armConfirmView({confirm: 3}), {show: true, stop: 3});
  assert.deepEqual(app.armConfirmView({confirm: 1}), {show: true, stop: 1});
  for (const arm of [{confirm: null}, {}, null, undefined, {confirm: '3'}, {confirm: true}, {confirm: 1.5}]) {
    assert.deepEqual(app.armConfirmView(arm), {show: false, stop: null}, JSON.stringify(arm));
  }
});

test('答えるボタンが送る arm_confirm はいま出している番号を載せる', () => {
  assert.deepEqual(app.armConfirmMessage(3), {t: 'arm_confirm', stop: 3});
  assert.deepEqual(app.armConfirmMessage(4), {t: 'arm_confirm', stop: 4});
  const view = app.armConfirmView({confirm: 7});
  assert.deepEqual(app.armConfirmMessage(view.stop), {t: 'arm_confirm', stop: 7});
});

test('測定機構の表示は付いているか・通信・確認待ちを出す（spec §0.2）', () => {
  assert.equal(app.armStatusText(null), '—');
  assert.match(app.armStatusText({attached: null, link: null, confirm: null, out: null}), /未確認/);
  assert.match(app.armStatusText({attached: true, link: true, confirm: null, out: false}), /通信中・格納位置/);
  assert.match(app.armStatusText({attached: true, link: true, confirm: null, out: true}), /通信中・腕が出ている/);
  assert.match(app.armStatusText({attached: true, link: false, confirm: null, out: null}), /通信できない/);
  assert.match(app.armStatusText({attached: true, link: false, confirm: 2, out: null}), /確認待ち/);
  assert.match(app.armStatusText({attached: null, link: false, confirm: 1, out: null}), /確認待ち/);
});

test('止めた理由 ARM_LINK の文言（names §3）', () => {
  const shown = app.reasonText('ARM_LINK');
  assert.equal(shown.cls, 'ng');
  assert.match(shown.text, /測定機構と通信できない/);
});

test('state が ui_state_timeout_ms 届かないとき「接続切れ」', () => {
  assert.equal(app.stateStale(null, 5000, 1000), true);
  assert.equal(app.stateStale(0, 1000, 1000), false);
  assert.equal(app.stateStale(0, 1001, 1000), true);
});

/* --- 設定画面 --- */

const GOOD = {
  lift_up: {min: 10, max: 60, init: 30},
  lift_down: {min: 10, max: 60, init: 30},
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

test('設定の検証は 2 項目＋上限が Save できる形を通す（spec §2）', () => {
  const result = app.validateSettingsDraft(GOOD);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

test('モータへの出力の上限は 10〜100 の整数（spec §2.1）', () => {
  assert.equal(app.validateSettingsDraft(withMotor(10)).ok, true);
  assert.equal(app.validateSettingsDraft(withMotor(100)).ok, true);
  assert.equal(app.validateSettingsDraft(withMotor(9)).ok, false);
  assert.equal(app.validateSettingsDraft(withMotor(101)).ok, false);
  assert.equal(app.validateSettingsDraft(withMotor('')).ok, false);
  assert.equal(app.validateSettingsDraft(withMotor('abc')).ok, false);
  assert.equal(app.validateSettingsDraft(withMotor(50.5)).ok, false);
  const missing = JSON.parse(JSON.stringify(GOOD));
  delete missing.motor_max_pct;
  assert.equal(app.validateSettingsDraft(missing).ok, false);
  const over = app.validateSettingsDraft(withMotor(101));
  assert.match(over.errors[0].text, /モータへの出力の上限/);
});

test('下限 > 上限は保存できない', () => {
  const result = app.validateSettingsDraft(withChange('lift_up', 'min', 70));
  assert.equal(result.ok, false);
  assert.match(result.errors[0].text, /上昇/);
  assert.match(result.errors[0].text, /下限 ≦ 初期値 ≦ 上限/);
});

test('初期値が上限を超える / 下限より小さいものも保存できない', () => {
  assert.equal(app.validateSettingsDraft(withChange('lift_down', 'init', 61)).ok, false);
  assert.equal(app.validateSettingsDraft(withChange('lift_up', 'init', 9)).ok, false);
});

test('絶対的な範囲を外すのも保存できない（protocol §3）', () => {
  assert.equal(app.validateSettingsDraft(withChange('lift_up', 'max', 256)).ok, false);
  assert.equal(app.validateSettingsDraft(withChange('lift_up', 'min', -1)).ok, false);
  const over = app.validateSettingsDraft(withChange('lift_up', 'max', 256));
  assert.match(over.errors[0].text, /mm\/s/);
});

test('数値でない・空欄は保存できない', () => {
  assert.equal(app.validateSettingsDraft(withChange('lift_down', 'min', '')).ok, false);
  assert.equal(app.validateSettingsDraft(withChange('lift_down', 'min', 'abc')).ok, false);
  const missing = JSON.parse(JSON.stringify(GOOD));
  delete missing.lift_down.init;
  assert.equal(app.validateSettingsDraft(missing).ok, false);
});

test('理由の文言は 1 行にまとめる（画面からはみ出さない）', () => {
  assert.equal(app.settingsErrorText([]), '');
  const many = app.validateSettingsDraft({
    lift_up: {min: 70, max: 60, init: 30},
    lift_down: {min: 10, max: 5, init: 30},
    motor_max_pct: 50,
  });
  assert.equal(many.errors.length, 2);
  assert.equal(app.settingsErrorText(many.errors), '上昇: 下限 ≦ 初期値 ≦ 上限 にしてください（ほか 1 件）');
});

/* --- th-system に合わせた画面（WP-LIFTUI-09） --- */

test('床からの高さは camera_base_mm を足す（§4）。読めなければ —', () => {
  assert.equal(app.floorHeightText(1200, true, 1800), '3000');
  assert.equal(app.floorHeightText(0, true, 1800), '1800'); // 下端にいても押せる前提。表示は床から
  assert.equal(app.floorHeightText(1200, false, 1800), '—');
  assert.equal(app.floorHeightText(null, true, 1800), '—');
});

test('目標の入力（床から mm）→ target_mm は camera_base_mm を引く（§4）', () => {
  assert.equal(app.targetFromFloor('2400', 1800), 600);
  assert.equal(app.targetFromFloor('1800', 1800), 0); // 下端
  assert.equal(app.targetFromFloor('2645', 1800), 845); // 上端（845。2026-12-11 にカメラの高さで床から 3300 mm にして 1145 から）
  assert.equal(app.targetFromFloor('1799', 1800), null);
  assert.equal(app.targetFromFloor('2646', 1800), null);
  assert.equal(app.targetFromFloor('', 1800), null);
  assert.equal(app.targetFromFloor('abc', 1800), null);
});

test('「停止する │ 目標の高さへ」トグルは入力欄の今の値で毎回計算する（§1.4）', () => {
  // 止まっている。入力が範囲内で現在と違う → 目標へだけ押せる（緑の .can 相当）
  const t = app.toggleState('2400', 1800, 500, true, false);
  assert.deepEqual(t, {goCan: true, goWhy: null, stopCan: false, stopWhy: '止めるものがありません'});
  // 移動中は停止だけ押せる
  const m = app.toggleState('2400', 1800, 500, true, true);
  assert.equal(m.goCan, false); assert.equal(m.goWhy, '移動中です');
  assert.equal(m.stopCan, true);
  // 同じ高さ・範囲外・空欄・読めないは目標へ押せない
  assert.equal(app.toggleState('2400', 1800, 600, true, false).goCan, false); // 600=2400-1800 同じ高さ
  assert.equal(app.toggleState('3000', 1800, 1200, true, false).goCan, false); // 同じ高さ
  assert.equal(app.toggleState('100', 1800, 500, true, false).goCan, false);
  assert.equal(app.toggleState('', 1800, 500, true, false).goCan, false);
  assert.equal(app.toggleState('2400', 1800, 500, false, false).goCan, false);
  // 止まっているのに停止するが押せない（変異の縛り）
  assert.equal(app.toggleState('2400', 1800, 500, true, false).stopCan, false);
});

test('状態の札は §1.2（昇降部の画面）', () => {
  assert.deepEqual(app.pillFor(null, null, true), {text: '状態不明', tone: 'warn'});
  assert.deepEqual(app.pillFor({owner: 'ui', dir: 'up'}, null, false), {text: '上昇中', tone: 'go'});
  assert.deepEqual(app.pillFor({owner: 'ui', dir: 'down'}, null, false), {text: '下降中', tone: 'go'});
  assert.deepEqual(app.pillFor({owner: 'ui', dir: 'up'}, 'bottom', false), {text: '下端へ移動中', tone: 'go'});
  assert.deepEqual(app.pillFor({owner: 'button', dir: 'up'}, null, false), {text: '物理ボタンで操作中', tone: ''});
  assert.deepEqual(
    app.pillFor({owner: 'module', owner_name: 'fk', dir: 'up', modules: [{name: 'fk', busy_label: '測定操作中'}]}, null, false),
    {text: '測定操作中', tone: ''});
  assert.deepEqual(app.pillFor({owner: null, dir: 'stop'}, null, false), {text: '', tone: ''});
});

test('下段は平常なら空。異常は切断＞測定機構＞上端の検知なし。腕は true でも出さない（§1.2）', () => {
  assert.deepEqual(app.faultEntries({top_detect: true, arm: null}, false), []);
  const cut = app.faultEntries(null, true);
  assert.ok(cut.some((e) => e.text === '昇降部と切断' && e.cls === 'ab'));
  const arm = app.faultEntries({top_detect: true, arm: {link: false, confirm: 1, out: null}}, false);
  assert.ok(arm.some((e) => e.text === '測定機構と通信できない'));
  // 腕が出ていても（原点の前でも）、下段に「腕が出ています」は出さない（2026-12-12）
  const out = app.faultEntries({top_detect: false, height_ok: true, arm: {link: true, out: true}}, false);
  assert.ok(!out.some((e) => e.text.includes('腕が出ています')));
  assert.ok(out.some((e) => e.text === '上端の検知なし' && e.blink === true));
  const home = app.faultEntries({top_detect: true, height_ok: false, arm: {link: true, out: true}}, false);
  assert.ok(!home.some((e) => e.text.includes('腕が出ています')));
});

test('直近の異常は解消後 recent_fault_ms の間だけ残る', () => {
  const now = Date.now();
  assert.match(app.recentFaultText({text: '昇降部と切断', at: now}, now), /直近の異常：昇降部と切断/);
  assert.equal(app.recentFaultText({text: '昇降部と切断', at: now - 180001}, now), null);
  assert.equal(app.recentFaultText(null, now), null);
});

test('天井を使うか（#stCeil）', () => {
  assert.equal(app.ceilingUseText({used: true}, 'ui'), '使う');
  assert.equal(app.ceilingUseText({used: false, standalone: 'SETTING_OFF'}, 'ui'), '使わない（設定が切）');
  assert.equal(app.ceilingUseText({used: false, standalone: 'NO_SOURCE'}, null), '使わない（通信なし）');
  assert.equal(app.ceilingUseText(null, null), '—');
});

test('目標の範囲と満量は camera_top_mm − camera_base_mm（取れないときは 845。WP-LIFT-27）', () => {
  assert.equal(app.gaugeFullMm(2000, 3500), 1500);
  assert.equal(app.gaugeFullMm(1800, 2645), 845);
  assert.equal(app.gaugeFullMm(1800, null), 845);
  assert.equal(app.gaugeFullMm(1800, undefined), 845);
  assert.equal(app.gaugeFullMm(1800), 845);
  assert.equal(app.targetFromFloor('3500', 2000, 3500), 1500);  // 上端ちょうど
  assert.equal(app.targetFromFloor('3501', 2000, 3500), null);  // 上端より上
  assert.equal(app.targetFromFloor('2900', 2000, 3500), 900);
  const t = app.toggleState('3500', 2000, 0, true, false, 3500);
  assert.equal(t.goCan, true);
  const out = app.toggleState('3501', 2000, 0, true, false, 3500);
  assert.equal(out.goCan, false);
  assert.match(out.goWhy, /目標は 2000〜3500 mm/);
  // 引数なし（古い昇降部）は今までどおり 845
  assert.equal(app.toggleState('2845', 2000, 0, true, false).goCan, true);
});

test('上端でのカメラの高さは 0〜6000 の整数で、差は 100 mm 以上（§2.5）', () => {
  assert.equal(app.SETTING_CAMERA_TOP.key, 'camera_top_mm');
  for (const good of [0, 3300, 6000]) assert.equal(app.validateCameraTop(good).ok, true);
  for (const bad of [-1, 6001, 3300.5, 'abc', '', null]) assert.equal(app.validateCameraTop(bad).ok, false);
  assert.equal(app.validateHeights(2000, 2100).ok, true);   // 差ちょうど 100
  assert.equal(app.validateHeights(2000, 2099).ok, false);  // 差 99
  assert.match(app.validateHeights(2000, 2099).text, /100 mm 以上/);
  assert.equal(app.validateHeights(2000, 3500).ok, true);
  assert.equal(app.validateHeights(5001, 6000).ok, false);
  assert.equal(app.validateHeights(2000, 6001).ok, false);
  assert.equal(app.topDiffText(2000, 3500), '上端は下端から 1500 mm');
  assert.equal(app.topDiffText('', 3500), null);
  assert.equal(app.topDiffText(2000, null), null);
});

test('下端でのカメラの高さは 0〜5000 の整数（§4）', () => {
  assert.equal(app.SETTING_CAMERA_BASE.key, 'camera_base_mm');
  for (const good of [0, 1800, 5000]) assert.equal(app.validateCameraBase(good).ok, true);
  for (const bad of [-1, 5001, 1800.5, 'abc', '', null]) assert.equal(app.validateCameraBase(bad).ok, false);
});

test('測った速さの表示は #height の下の小さい文字', () => {
  assert.equal(app.liftSpeedText('up', 100, 98), '上昇中 100 mm/s（測定 98 mm/s）');
  assert.equal(app.liftSpeedText('stop', 0, 0), '');
});

test('camera_base_mm が 0 のとき既定に化けない（0 は正しい値）', () => {
  assert.equal(app.targetFromFloor('500', 0), 500);
  assert.equal(app.targetFromFloor('0', 0), 0);
  assert.equal(app.targetFromFloor('845', 0), 845);
  // トグルの範囲は 0〜845（上端）
  const t = app.toggleState('500', 0, 100, true, false);
  assert.equal(t.goCan, true);
  const out = app.toggleState('2000', 0, 100, true, false);
  assert.equal(out.goCan, false);
  assert.match(out.goWhy, /目標は 0〜845 mm/);
  // 有限でないときだけ既定（2455。2026-12-07 に 1800 から）
  assert.equal(app.targetFromFloor('2955', null), 500);
  assert.equal(app.targetFromFloor('2955', 'x'), 500);
});

test('警告の音が鳴らないときは理由を出してそのまま動くことを知らせる（WP-LIFT-25）', () => {
  // audible: no のときだけ出す（変異 11）
  assert.equal(app.warnText({on: true, audible: 'no', reason: 'no_reply'}),
    '警告の音が鳴りません（機体のスピーカーから返事がありません）。昇降機はそのまま動きます');
  assert.equal(app.warnText({on: true, audible: 'no', reason: 'muted'}),
    '警告の音が鳴りません（機体の画面で音が切られています）。昇降機はそのまま動きます');
  assert.match(app.warnText({on: true, audible: 'no', reason: 'preempted'}), /ほかの音を鳴らしています/);
  assert.match(app.warnText({on: true, audible: 'no', reason: 'no_audio'}), /機体で音を出せません/);
  assert.match(app.warnText({on: true, audible: 'no', reason: 'not_playing'}), /鳴っていません/);
  assert.match(app.warnText({on: true, audible: 'no', reason: ''}), /鳴っていません/);
  // それ以外・古いファーム（warn 無し）では出さない
  assert.equal(app.warnText({on: true, audible: 'ok', reason: ''}), null);
  assert.equal(app.warnText({on: true, audible: 'wait', reason: ''}), null);
  assert.equal(app.warnText({on: false, audible: 'none', reason: ''}), null);
  assert.equal(app.warnText(undefined), null);
  assert.equal(app.warnText(null), null);
});

test('update の start で操作のボタンを無効にし、failed で元に戻す（WP-LIFT-23）', () => {
  assert.equal(app.updateDisablesButtons('start'), true);
  assert.equal(app.updateDisablesButtons('failed'), false);
  assert.equal(app.updateDisablesButtons(null), false);
  assert.equal(app.updateText('start'), 'ファームを更新中です。終わると昇降部が再起動します');
  assert.equal(app.updateText('failed'), '更新に失敗しました（前の版のまま動いています）');
  assert.equal(app.updateText(null), null);
  // faultEntries（下段の通知）にも同じ文言が出る
  const startEntries = app.faultEntries(null, false, 'start');
  assert.ok(startEntries.some((e) => e.text === app.UPDATE_START_TEXT));
  const failedEntries = app.faultEntries(null, false, 'failed');
  assert.ok(failedEntries.some((e) => e.text === app.UPDATE_FAILED_TEXT));
  const idleEntries = app.faultEntries(null, false, null);
  assert.ok(!idleEntries.some((e) => e.text === app.UPDATE_START_TEXT));
});
