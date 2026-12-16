// 使い方: node camera/web/tests/browser_paths.js [http://127.0.0.1:18000/]
//   playwright が require できないときは PLAYWRIGHT_PATH=<.../node_modules/playwright> を付ける。
//   ブラウザは既定で /usr/bin/google-chrome（CHROME_PATH で変更）。
//   ONLY=16,17,23 で番号を絞れる。
//   先に `python -m hve_camera --fake --port 18000` を立てておく。
//
// ブラウザの「経路」を通す試験（WP-UI-09 の新画面）。
// 1. 上昇ボタンを押している間 state.lift.dir が up、離すと stop に戻る
// 2. 上昇ボタンを押したままページを閉じると、別の画面から見て昇降が止まる
// 3. 設定で不正値（下限 > 上限）を入れると保存されない
// 4. ズームの「＋」で state.zoom が 1.5 になり、映像の <img> の大きさは変わらない
// 5. 映像が無いときと途絶えたとき「映像がありません」が見え、壊れた画像（アイコン・alt 文字）が見えない
// 6〜8: 上端の検知なし（下段）・IO_LOST の文言（下段）・静止画
// 9: 静止画が取れないときは案内を出す
// 10: 止まっている間の天井までと上昇ボタン
// 11: 確かめの失敗が 1 回では出さない（probe の失敗回数）
// 12〜13: 静止画の拡大・移動（その端末の中だけ）
// 14: 単体の操作で天井を使わない理由を出す
// 15: 設定の天井の閾値を保存すると中継され判定に効く
// 16: 省電力の重ね表示と touch
// 17: 視点リセット（view_reset を送り、原点を取り直す）
// 18: ARM_LINK は案内だけで確認のボタンも arm_confirm も無く、腕が出ていても警告は出さない
// 19〜21: 目標の高さへ・下端へ（床からの値で送る）
// 22: 設定のヨーの原点取りセンサ
// 23: スティックで look を送り続けて release_look でやめる
// 24: 十字（localStorage）とピッチ逆転
// 25: 床からの高さとトグル（入力欄主体・下端で押せる・停止は移動中だけ押せる）
// 26: 押せないボタンを押すと理由の吹き出しが出る
// 27: 上昇ボタンは緑で塗らない
// 純関数の試験（web.test.js）ではこの経路は縛れないので、ブラウザで通す。
const assert = require('node:assert/strict');
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const BASE = (process.argv[2] || 'http://127.0.0.1:18000/').replace(/\/$/, '');
const PORT = Number(new URL(BASE).port || 80);
const VIEWPORT = {width: 900, height: 500};

// 画面側とカメラ部の時間（names §5 と camera/config/params.toml）。
// HOLD_MS だけ送らないとカメラ部が TIMEOUT_MS で止めるので、「押し続けた」ことの境目になる
const HOLD_MS = 100;
const TIMEOUT_MS = 400;
const STATE_MS = 100;
const FAKE_PORT = 8080; // `hve_video` の既定ポート（静止画は映像と同じポート）

async function postFake(payload) {
  const response = await fetch(`${BASE}/api/fake`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(`POST /api/fake が ${response.status}: ${await response.text()}`);
}

/** 設定の `ceiling_standalone` を替える（昇降部へ中継される。偽物のモードでは偽の昇降設定が変わる） */
async function putStandalone(value) {
  const got = await (await fetch(`${BASE}/api/settings`)).json();
  const body = Object.assign({}, got.settings, {ceiling_standalone: value});
  const response = await fetch(`${BASE}/api/settings`, {
    method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`PUT /api/settings が ${response.status}`);
}

/** 設定の `camera_base_mm` を替える（昇降部へ中継される） */
async function putBase(value) {
  const got = await (await fetch(`${BASE}/api/settings`)).json();
  const body = Object.assign({}, got.settings, {camera_base_mm: value});
  const response = await fetch(`${BASE}/api/settings`, {
    method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`PUT /api/settings が ${response.status}`);
}

/** 上昇できる状態へそろえる（天井の ok が false のあいだは上昇しない） */
async function allowUp(height = 1200) {
  await postFake({ceiling: {status: 'MEASURED', mm: 2600}, height_mm: height, bottom: false});
}

/**
 * 偽物の下端は、上昇の途中で `bottom` が偽に上書きされる（偽の昇降部の模擬）。
 * 試験が始まる前に貼った goto が残っていると `bottom: true` を送っても消えるので、
 * 下端の状態が見えるまで繰り返し送る。
 */
function keepBottom() {
  const timer = setInterval(() => {
    postFake({height_mm: 0, bottom: true}).catch(() => {});
  }, 150);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * 偽物の天井は `POST` した値のあともう測らないので、`ceiling_stale_ms`（600 ms）を
 * 越えると「値なし」になる。実物のセンサーが続けて値を返すのと同じ状況を作って、
 * 試験しているあいだは上昇の許可を保つ。
 */
function keepCeiling() {
  const timer = setInterval(() => {
    postFake({ceiling: {status: 'MEASURED', mm: 2600}}).catch(() => {});
  }, 150);
  timer.unref();
  return () => clearInterval(timer);
}

/** 画面の向こう側として状態を観察する WS */
function observe() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  let latest = null;
  const opened = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  ws.addEventListener('message', (event) => {
    const data = JSON.parse(event.data);
    if (data && data.t === 'state') latest = data;
  });
  return {
    opened,
    latest: () => latest,
    async waitFor(pred, ms, label) {
      const until = Date.now() + ms;
      while (Date.now() < until) {
        if (latest && pred(latest)) return latest;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(
        `${label}: ${ms} ms 以内に条件を満たす state が来なかった（最新 ${JSON.stringify(latest && {
          clients: latest.clients, active_axis: latest.active_axis,
          look: latest.look, dir: latest.lift && latest.lift.dir, reason: latest.reason, zoom: latest.zoom,
        })}）`
      );
    },
    close: () => ws.close(),
  };
}

/** 画面を開く。state が来たのを待って、JavaScript のエラーも拾っておく */
async function openScreen(browser) {
  const page = await browser.newPage({viewport: VIEWPORT});
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(BASE + '/');
  await page.waitForFunction(
    () => typeof last_state !== 'undefined' && last_state && typeof last_state.clients === 'number',
    null,
    {timeout: 5000}
  );
  // 失敗しても「押したままの画面」を残さないようにする
  const cleanup = async () => {
    await page.mouse.up().catch(() => {});
    await page.close().catch(() => {});
  };
  return {page, errors, cleanup};
}

/** 上昇のボタンで押す（pointerdown だけ。離さない） */
async function pressUp(page) {
  const box = await page.locator('button[data-axis=lift_up]').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
}

// 映像（`hve_video`）は別プロセス。試験の中で出し入れして「来た / 途絶えた」を作る
const {spawn} = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const PYTHON = process.env.PYTHON || path.resolve(__dirname, '../../../.venv/bin/python');
const VIDEO_MS = 20000;

function waitPort(port, timeout_ms) {
  /** ポートが返事を始めるまで待つ（`hve_video` の準備を待つ）。 */
  const deadline = Date.now() + timeout_ms;
  return new Promise((resolve, reject) => {
    const probe = () => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => {socket.destroy(); resolve();});
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() > deadline) {
          reject(new Error(`ポート ${port} が ${timeout_ms} ms 内に開かなかった`));
          return;
        }
        setTimeout(probe, 100);
      });
    };
    probe();
  });
}

async function startVideo(port) {
  /** 偽の映像を配信し始める。 */
  // `hve_video` は入れていない（`pyproject.toml` §packages）ので `camera/` で起動する
  const child = spawn(PYTHON, ['-m', 'hve_video', '--fake', '--port', String(port)], {
    cwd: path.resolve(__dirname, '../../../camera'),
    stdio: 'ignore',
  });
  try {
    await waitPort(port, VIDEO_MS);
  } catch (err) {
    child.kill();
    throw err;
  }
  return child;
}

async function stopVideo(child) {
  /** 配信を止める（途絶えた状態を作る）。 */
  const gone = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await gone;
}

const tests = [];
const test = (name, body) => tests.push({name, body});

/* --- 1. 押している間だけ動く ------------------------------------------------- */
test('1 上昇を押している間 up、離すと stop に戻る', async (browser) => {
  await allowUp();
  const stopCeiling = keepCeiling();
  const {page, errors, cleanup} = await openScreen(browser);
  const watcher = observe();
  await watcher.opened;
  try {
    await pressUp(page);
    await watcher.waitFor((s) => s.lift.dir === 'up' && s.active_axis === 'lift_up', 1000, '押した直後に上昇');

    // 定期送信の確認。1 回しか送らないとカメラ部が hold_timeout_ms で止めるので、
    // 6 周期ぶん（600 ms）見て、指を離すまでずっと上昇のままであることを確かめる
    const started = Date.now();
    const samples = [];
    while (Date.now() - started < 6 * HOLD_MS) {
      const state = watcher.latest();
      samples.push({
        at: Date.now() - started,
        dir: state.lift.dir,
        active: state.active_axis,
        reason: state.reason,
      });
      await page.waitForTimeout(HOLD_MS / 2);
    }
    const held = samples.filter((s) => s.at >= 2 * HOLD_MS);
    assert.ok(held.length >= 4, `定期送信: サンプルが少ない（${JSON.stringify(samples)}）`);
    assert.deepEqual([...new Set(held.map((s) => s.dir))], ['up'],
      `押している間はすべて up（${JSON.stringify(samples)}）`);
    assert.deepEqual([...new Set(held.map((s) => s.active))], ['lift_up']);

    await page.mouse.up();
    // 離したらすぐ放す。hold_timeout_ms（400 ms）までに放せなければ release を送っていない
    await watcher.waitFor((s) => s.active_axis === null, TIMEOUT_MS - 2 * STATE_MS, '離した直後に active_axis が消える');
    const stopped = await watcher.waitFor((s) => s.lift.dir === 'stop', TIMEOUT_MS, '離した直後に止まる');
    assert.notEqual(stopped.reason, 'HOLD_TIMEOUT', '離したのに HOLD_TIMEOUT で止まった');
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    watcher.close();
    stopCeiling();
    await cleanup();
  }
});

/* --- 2. 押したままページを閉じた ---------------------------------------------- */
test('2 押したままページを閉じると別の画面から見て止まる', async (browser) => {
  await allowUp();
  const stopCeiling = keepCeiling();
  const {page, cleanup} = await openScreen(browser);
  const watcher = observe();
  await watcher.opened;
  try {
    await pressUp(page);
    await watcher.waitFor((s) => s.lift.dir === 'up', 1000, '押しているあいだ上昇');
    await page.close(); // 離さずに閉じる

    await watcher.waitFor((s) => s.active_axis === null, 1500, 'ページを閉じた後に active_axis が消える');
    const stopped = await watcher.waitFor((s) => s.lift.dir === 'stop', 1500, 'ページを閉じた後に止まる');
    assert.notEqual(stopped.active_axis, 'lift_up');
    assert.equal(watcher.latest().clients, 1, '閉じた画面の WS だけが切れている');
  } finally {
    watcher.close();
    stopCeiling();
    await page.close().catch(() => {});
  }
});

/* --- 3. 不正値は保存しない ---------------------------------------------------- */
test('3 下限 > 上限は保存されない（PUT を出さない・サーバーの値も変わらない）', async (browser) => {
  const before = await (await fetch(`${BASE}/api/settings`)).json();
  const {page, cleanup} = await openScreen(browser);
  try {
    // 速度スライダーの範囲は設定どおり、**位置は初期値**（上限ではない）
    const slider = await page.evaluate(() => {
      const input = document.getElementById('sUp');
      return {value: input.value, min: input.min, max: input.max};
    });
    assert.equal(slider.min, String(before.settings.lift_up.min), 'スライダーの下限');
    assert.equal(slider.max, String(before.settings.lift_up.max), 'スライダーの上限');
    assert.equal(slider.value, String(before.settings.lift_up.init), 'スライダーの位置は初期値');

    const puts = [];
    page.on('request', (request) => {
      if (request.method() === 'PUT') puts.push(request.url());
    });

    await page.click('#openSettings');
    await page.waitForSelector('#scSet.show');
    // 既定（下限 10・上限 200・初期値 100）では下限 70 は有効なので、下限 300 で不一致を作る
    await page.fill('#stBody tr[data-key="lift_up"] input[data-f="min"]', '300');
    assert.equal(await page.locator('#saveSpeed').isDisabled(), true, '保存ボタンが無効');
    assert.match(await page.locator('#stErr').innerText(), /下限 ≦ 初期値 ≦ 上限/, '理由が出ている');
    await page.locator('#saveSpeed').click({force: true}).catch(() => {}); // 無効でも押してみる
    await page.waitForTimeout(200);
    assert.deepEqual(puts, [], `PUT を送っていない（${JSON.stringify(puts)}）`);

    const after = await (await fetch(`${BASE}/api/settings`)).json();
    assert.deepEqual(after.settings, before.settings, 'サーバーの設定が変わっていない');
  } finally {
    await cleanup();
  }

  // サーバーの検証は最後の砦。強制で送ると 400 で理由を返す
  const forced = await fetch(`${BASE}/api/settings`, {
    method: 'PUT',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({...before.settings, lift_up: {min: 70, max: 60, init: 30}}),
  });
  assert.equal(forced.status, 400, 'サーバーが 400 を返す');
});

/* --- 4. ズームはカメラ部だけ -------------------------------------------------- */
test('4 ズームの「＋」で state.zoom が 1.5、<img> の大きさは変わらない', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  const watcher = observe();
  try {
    // 新しい WS がつながると倍率は 1 に戻るので、「＋」の前に別の画面でつないでから押す
    await watcher.opened;
    await watcher.waitFor((s) => s.zoom === 1, 2000, '最初は 1 倍');

    const image = page.locator('#videoImage');
    assert.match(await image.getAttribute('src'), /\/stream$/, '映像は /stream を向いている');
    // フレームが来ないあいだ `<img>` は隠れているので、DOM の矩形で測る
    const imageRect = () => page.evaluate(() => {
      const rect = document.getElementById('videoImage').getBoundingClientRect();
      return {width: rect.width, height: rect.height};
    });
    const before = await imageRect();

    await page.click('#zIn');
    const zoomed = await watcher.waitFor((s) => s.zoom === 1.5, 2000, '＋ で 1.5 倍');
    assert.equal(zoomed.zoom, 1.5);
    await page.waitForFunction(() => document.getElementById('zLvl').textContent.trim() === '1.5×', null, {timeout: 3000});
    assert.equal((await page.locator('#zLvl').innerText()).trim(), '1.5×', '画面に出る倍率は state と同じ');

    const after = await imageRect();
    assert.equal(Math.round(after.width), Math.round(before.width),
      `<img> の幅が変わった（${before.width}→${after.width}）`);
    assert.equal(Math.round(after.height), Math.round(before.height),
      `<img> の高さが変わった（${before.height}→${after.height}）`);
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    watcher.close();
    await cleanup();
  }
});

/* --- 5. 映像が無いとき / 途絶えたとき --------------------------------------- */
test('5 映像が無いときと途絶えたとき「映像がありません」が見え、壊れた画像が見えない',
  async (browser) => {
    const {page, errors, cleanup} = await openScreen(browser);
    let video = null;
    const nosig = page.locator('#nosig');
    const image = page.locator('#videoImage');
    try {
      // (1) 映像が無いとき: 壊れた画像のアイコンと alt の文字を見せない
      await nosig.waitFor({state: 'visible', timeout: 5000});
      assert.equal((await nosig.innerText()).trim(), '映像がありません');
      assert.equal(await image.getAttribute('alt'), 'カメラ映像', 'alt は読み上げのために残す');
      assert.equal(await image.isVisible(), false, '壊れた <img> が見える');
      // 隠すのは `<img>` だけ（高さの OSD は出す）
      assert.equal(await page.locator('#osdP').isVisible(), true, 'ピッチの OSD が見えない');

      // (2) 映像を配り始めたら出す（`<img>` だけ）。案内は消す
      const port = Number(new URL(await image.getAttribute('src')).port);
      video = await startVideo(port);
      await image.waitFor({state: 'visible', timeout: VIDEO_MS});
      assert.equal(await nosig.isVisible(), false, '映像が来ても案内が残る');

      // (3) 途絶えたら戻す（取り直しは `video_probe_ms` ごと）
      await stopVideo(video);
      video = null;
      await nosig.waitFor({state: 'visible', timeout: VIDEO_MS});
      assert.equal(await image.isVisible(), false, '途絶えても壊れた <img> が見える');
      assert.deepEqual(errors, [], '画面に JavaScript のエラー');
    } finally {
      if (video !== null) await stopVideo(video);
      await cleanup();
    }
  });

/* --- 6. 上端の検知なしは下段に出る ------------------------------------------ */
test('6 top_detect が false のあいだ「上端の検知なし」が下段に出る（偽の昇降部は false）', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  try {
    // 下段（#faultBox）に出る
    const fault = page.locator('#faultBox');
    await page.waitForFunction(
      () => document.getElementById('faultBox').textContent.includes('上端の検知なし'),
      null, {timeout: 3000});
    const text = await fault.innerText();
    assert.ok(text.includes('上端の検知なし'), `下段に上端の検知なしが出ていない: ${text}`);
    // 黄の項目（ab blink）の頭に三角の注意の svg が付く（em・past には付けない。ui-th §1.2）
    const warn = await page.evaluate(() => {
      const box = document.getElementById('faultBox');
      const ab = box.querySelector('.al.ab');
      const em = box.querySelector('.al.em');
      const past = box.querySelector('.al.past');
      return {
        abSvg: ab ? !!ab.querySelector('svg') : false,
        emSvg: em ? !!em.querySelector('svg') : null,
        pastSvg: past ? !!past.querySelector('svg') : null,
      };
    });
    assert.equal(warn.abSvg, true, '黄の項目に注意の svg が付いていない');
    assert.equal(warn.emSvg, null, '切断（em）には svg が付いている');
    assert.equal(warn.pastSvg, null, '直近（past）には svg が付いている');
    // 持ち主や昇降部の画面の数は設定の「端末と接続」区分へ移した
    await page.click('#openSettings');
    await page.waitForSelector('#scSet.show');
    await page.click('#secList [data-sec="conn"]');
    const conn = async (id) => page.evaluate((i) => document.getElementById(i).textContent, id);
    assert.match(await conn('cnOwner'), /^持ち主 /);
    assert.equal(await conn('cnLiftUi'), '0 台');
    assert.deepEqual(errors, []);
  } finally {
    await cleanup();
  }
});

test('7 IO_LOST のとき下段に文言が出る', async (browser) => {
  await postFake({io_lost: true});
  const {page, cleanup} = await openScreen(browser);
  try {
    await page.waitForFunction(
      () => document.getElementById('faultBox').textContent.includes('Arduino 応答なし'),
      null, {timeout: 3000});
    const fault = page.locator('#faultBox');
    assert.ok((await fault.innerText()).includes('Arduino 応答なし'));
  } finally {
    await postFake({io_lost: false});
    await cleanup();
  }
});

// 1×1 の PNG（静止画の代わりに返す）
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64');

test('8 静止画のボタンで :8080/snapshot を取り寄せ、重ねて出し、閉じると戻る', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  const requests = [];
  try {
    const port = await page.evaluate(() => Number(new URL(document.getElementById('videoImage').src).port));
    await page.route('**/snapshot', (route) => {
      requests.push(route.request().url());
      route.fulfill({status: 200, contentType: 'image/png', body: PNG_1PX});
    });
    assert.equal(await page.locator('#snapshot').isVisible(), false, '押す前は出ていない');
    await page.click('#snapBtn');
    await page.locator('#snapshot').waitFor({state: 'visible', timeout: 3000});
    await page.waitForFunction(() => document.getElementById('snapImage').complete
      && document.getElementById('snapImage').naturalWidth > 0, null, {timeout: 3000});
    assert.equal(requests.length, 1, `/snapshot を 1 回取り寄せた（${JSON.stringify(requests)}）`);
    const url = new URL(requests[0]);
    assert.equal(url.port, '8080', 'ポートは 8080');
    assert.equal(Number(url.port), port, '映像と同じポート');
    assert.equal(url.pathname, '/snapshot');
    assert.equal(url.hostname, new URL(BASE).hostname, '宿主は画面と同じ');
    assert.equal(await page.locator('#snapImage').isVisible(), true, '静止画が見える');
    // 映像の枠の中に重なっている
    const inside = await page.evaluate(() => document.getElementById('video').contains(document.getElementById('snapshot')));
    assert.equal(inside, true, '映像の上に重ねている');
    // 表示中も操作できる（昇降のボタンが映像の外で押せる）
    assert.equal(await page.locator('button[data-axis=lift_up]').isVisible(), true);

    await page.click('#snapClose');
    await page.locator('#snapshot').waitFor({state: 'hidden', timeout: 3000});
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    await cleanup();
  }
});

test('9 静止画が取れないときは案内を出す（壊れた画像を見せない）', async (browser) => {
  const {page, cleanup} = await openScreen(browser);
  try {
    await page.route('**/snapshot', (route) => route.fulfill({status: 503, body: ''}));
    await page.click('#snapBtn');
    await page.waitForFunction(() => document.getElementById('snapMsg').textContent.includes('静止画を取得できません'), null, {timeout: 3000});
    assert.ok(await page.locator('#snapMsg').isVisible(), '案内が出ていない');
    assert.equal((await page.locator('#snapMsg').innerText()).trim(), '静止画を取得できません');
    assert.equal(await page.locator('#snapImage').isVisible(), false);
  } finally {
    await cleanup();
  }
});

/* --- 10. 止まっている間の天井までと上昇ボタン（2026-10-07 実機） ------------------ */
test('10 止まっている間も天井までの距離は自分で測った値を出し、上昇ボタンは薄くならない', async (browser) => {
  const stopKeep = keepCeiling();
  const {page, errors, cleanup} = await openScreen(browser);
  try {
    await allowUp();
    await page.waitForFunction(
      () => document.getElementById('ceilGap').textContent.includes('2600'), null, {timeout: 3000});
    assert.ok((await page.locator('#ceilGap').innerText()).includes('2600'));
    assert.equal(
      await page.locator('button[data-axis=lift_up]').evaluate((el) => el.classList.contains('dis')),
      false, '止まっているだけで上昇ボタンを薄くしない');
    assert.deepEqual(errors, []);
  } finally {
    stopKeep();
    await cleanup();
  }
});

/* --- 11. 確かめ（fetch）の失敗が 1 回では「映像がありません」を出さない ---------- */
test('11 確かめが 1 回落ちても出さず、続けて落ちると出て、戻ると消える', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  let video = null;
  const nosig = page.locator('#nosig');
  const image = page.locator('#videoImage');
  let drop = 0; // 落とす確かめの残り回数（Infinity で落とし続ける）
  try {
    await page.route('**/stream', (route) => {
      // 確かめ（fetch）だけ落とす。<img>（image）は通す
      if (route.request().resourceType() === 'fetch' && drop > 0) {
        drop -= 1;
        return route.abort();
      }
      return route.continue();
    });
    const port = Number(new URL(await image.getAttribute('src')).port);
    video = await startVideo(port);
    await image.waitFor({state: 'visible', timeout: VIDEO_MS});

    // (a) 1 回だけ落とす: 次の確かめまでのあいだ一度も出ない
    drop = 1;
    let seen = false;
    const until = Date.now() + 1500 * 3;
    while (Date.now() < until) {
      if (await nosig.isVisible()) seen = true;
      await page.waitForTimeout(50);
    }
    assert.equal(drop, 0, '確かめを 1 回落とせていない');
    assert.equal(seen, false, '確かめが 1 回落ちただけで「映像がありません」が出た');
    assert.equal(await image.isVisible(), true);

    // (b) 落とし続ける: 出る
    drop = Infinity;
    await nosig.waitFor({state: 'visible', timeout: 10000});
    assert.equal(await image.isVisible(), false);

    // (c) 落とすのをやめる: 消える（確かめが成功して取り直す）
    drop = 0;
    await nosig.waitFor({state: 'hidden', timeout: 10000});
    await image.waitFor({state: 'visible', timeout: 10000});
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    if (video !== null) await stopVideo(video);
    await cleanup();
  }
});

/* --- 12〜13. 静止画の拡大・移動（その端末の中だけ） ---------------------- */
// 4:3 の PNG（枠 900×500 の映像の枠に contain で収まると、左右に余白ができる）
const PNG_4X3 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAFAAAAA8CAIAAAB+RarbAAAAYElEQVR4nO3PAQkAMAzAsGmafwGXdRmHPlABzZzdr5rnB8DAwMDAwMDfBFwPuB5wPeB6wPWA6wHXA64HXA+4HnA94HrA9YDrAdcDrgdcD7gecD3gesD1gOsB1wOuB1zvAuIP+jyGy9HjAAAAAElFTkSuQmCC', 'base64');

/** 静止画を開いて読み込みまで待つ。`/ws` へ送ったメッセージは window.__sent に溜める */
async function openSnapshotZoomed(page) {
  await page.evaluate(() => {
    window.__sent = [];
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) { window.__sent.push(String(data)); return send.call(this, data); };
  });
  await page.route('**/snapshot', (route) => route.fulfill({status: 200, contentType: 'image/png', body: PNG_4X3}));
  await page.click('#snapBtn');
  await page.waitForFunction(() => document.getElementById('snapImage').complete
    && document.getElementById('snapImage').naturalWidth > 0, null, {timeout: 3000});
  await page.waitForFunction(() => document.getElementById('snapImage').style.visibility === 'visible', null, {timeout: 3000});
}

const snapRect = (page) => page.evaluate(() => {
  const r = document.getElementById('snapImage').getBoundingClientRect();
  const m = new DOMMatrix(getComputedStyle(document.getElementById('snapImage')).transform);
  return {w: r.width, h: r.height, x: m.e, y: m.f, scale: m.a,
    label: document.getElementById('snapZLvl').textContent.trim()};
});

async function drag(page, dx, dy) {
  // ブラウザのポインタ移動はフレームで間引かれて、ずれる量が不安定になる。
  // `PointerEvent` を打つ（スティックも同じ座標系。ui-th §1.1）ので、短いずれを繰り返して端まで行く。
  const steps = 8;
  for (let i = 0; i < steps; i++) {
    const box = await page.locator('#snapshot').boundingBox();
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    const sx = dx / steps, sy = dy / steps;
    await page.evaluate(({cx, cy, sx, sy}) => {
      const box = document.getElementById('snapshot');
      const ev = (type, x, y) => new PointerEvent(type, {pointerId: 9, pointerType: 'mouse', bubbles: true, cancelable: true, clientX: x, clientY: y});
      box.dispatchEvent(ev('pointerdown', cx, cy));
      box.dispatchEvent(ev('pointermove', cx + sx / 2, cy + sy / 2));
      box.dispatchEvent(ev('pointermove', cx + sx, cy + sy));
      box.dispatchEvent(ev('pointerup', cx + sx, cy + sy));
    }, {cx, cy, sx, sy});
  }
}

test('12 静止画の「＋」で静止画だけが大きくなり、{"t":"zoom"} を送らず、閉じて開き直すと 1 倍に戻る', async (browser) => {
  const watcher = observe();
  const {page, errors, cleanup} = await openScreen(browser);
  try {
    await watcher.opened;
    await openSnapshotZoomed(page);
    const before = await snapRect(page);
    assert.equal(before.scale, 1);
    assert.equal(before.label, '1.0×');
    const videoBefore = await page.locator('#videoImage').boundingBox();

    await page.click('#snapZIn');
    await page.click('#snapZIn');
    const zoomed = await snapRect(page);
    assert.equal(zoomed.scale, 2, '静止画の倍率が 2 になる');
    assert.ok(Math.abs(zoomed.w - before.w * 2) < 1 && Math.abs(zoomed.h - before.h * 2) < 1,
      `静止画の見た目の大きさが 2 倍になる（${before.w}x${before.h} -> ${zoomed.w}x${zoomed.h}）`);
    assert.equal(zoomed.label, '2.0×', '倍率の表示が静止画の倍率');
    await page.click('#snapZOut');
    assert.equal((await snapRect(page)).scale, 1.5, '「−」で 1 段戻る');
    await page.click('#snapZLvl');
    assert.equal((await snapRect(page)).scale, 1, '倍率の表示を押すと 1 倍');

    // 映像の倍率・ほかの端末には影響しない
    await page.waitForTimeout(STATE_MS * 4);
    const sent = await page.evaluate(() => window.__sent);
    assert.equal(sent.some((text) => text.includes('"zoom"')), false, `zoom を送った（${JSON.stringify(sent)}）`);
    assert.equal(watcher.latest().zoom, 1, '映像の倍率が変わった');
    const videoAfter = await page.locator('#videoImage').boundingBox();
    assert.deepEqual(videoAfter, videoBefore, '映像の見た目は変わらない');

    // 拡大してずらしたあと、閉じて開き直すと 1 倍・ずれ 0
    for (let i = 0; i < 4; i += 1) await page.click('#snapZIn');
    await drag(page, -60, -40);
    const moved = await snapRect(page);
    assert.equal(moved.scale, 3);
    assert.ok(moved.x !== 0 || moved.y !== 0, 'ずれている');
    await page.click('#snapClose');
    await page.locator('#snapshot').waitFor({state: 'hidden', timeout: 3000});
    await page.click('#snapBtn');
    await page.waitForFunction(() => document.getElementById('snapImage').style.visibility === 'visible', null, {timeout: 3000});
    const reopened = await snapRect(page);
    assert.equal(reopened.scale, 1, '開き直したら 1 倍');
    assert.equal(reopened.x, 0);
    assert.equal(reopened.y, 0);
    assert.equal(reopened.label, '1.0×');
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    await cleanup();
    watcher.close();
  }
});

test('13 静止画は拡大したときだけドラッグでずれ、端を越えず、1 倍ではずれない', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  try {
    await openSnapshotZoomed(page);
    // 1 倍ではずれない（浮動小数点の丸め誤差は許す。見た目としてずれる量ではない）
    await drag(page, 80, 50);
    let rect = await snapRect(page);
    assert.ok(Math.abs(rect.x) < 0.001, `1 倍でドラッグすると静止画がずれた（x）: ${rect.x}`);
    assert.ok(Math.abs(rect.y) < 0.001, `1 倍でドラッグすると静止画がずれた（y）: ${rect.y}`);

    // 4 倍にして左上へ大きくずらす: 端で止まる
    for (let i = 0; i < 6; i += 1) await page.click('#snapZIn');
    assert.equal((await snapRect(page)).scale, 4);
    await drag(page, 40, 30);
    rect = await snapRect(page);
    assert.ok(rect.x > 0 && rect.y > 0, `右下へ引いたぶんずれる（${rect.x},${rect.y}）`);
    await drag(page, 3000, 3000);
    const far = await snapRect(page);
    const box = await page.locator('#snapshot').boundingBox();
    // ずれの限界は論理 px。枠は拡大率 k で割って論理 px に直す（画面の拡大率。ui-th §1.1）
    const k = await page.evaluate(() => {
      const a = document.getElementById('app').getBoundingClientRect();
      return a.width / document.getElementById('app').offsetWidth;
    });
    const fitted = Math.min((box.width / k) / 4, (box.height / k) / 3);        // 4:3 の絵が contain で収まる大きさ（1 倍。論理 px）
    const limitX = Math.max(0, (fitted * 4 * 4 - box.width / k) / 2);
    const limitY = Math.max(0, (fitted * 3 * 4 - box.height / k) / 2);
    assert.ok(Math.abs(far.x - limitX) < 1, `x は端（${limitX}）で止まる: ${far.x}`);
    assert.ok(Math.abs(far.y - limitY) < 1, `y は端（${limitY}）で止まる: ${far.y}`);
    await drag(page, -9000, -9000);
    const other = await snapRect(page);
    assert.ok(Math.abs(other.x + limitX) < 1 && Math.abs(other.y + limitY) < 1, `反対の端で止まる: ${other.x},${other.y}`);

    // 縮めると範囲も縮み、1 倍に戻すとずれも 0
    await page.click('#snapZLvl');
    rect = await snapRect(page);
    assert.equal(rect.x, 0);
    assert.equal(rect.y, 0);

    // 「＋」「−」「閉じる」は押せる位置にある（ドラッグの開始にならない）
    for (const id of ['#snapZIn', '#snapZLvl', '#snapZOut', '#snapClose']) {
      assert.equal(await page.locator(id).isVisible(), true, `${id} が見える`);
    }
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    await cleanup();
  }
});

// 14: 単体の操作（昇降部の画面・物理ボタン）が持ち主で天井を使わないときだけ、その理由を出す
test('14 単体の操作が持ち主で天井を使わないとき、天井の区分に理由が出る', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  const stopKeeping = keepCeiling();
  const note = async () => page.evaluate(() => document.getElementById('stCeilNote').textContent);
  try {
    await allowUp();
    await postFake({screen_owner: {owner: 'ui', standalone: 'SETTING_OFF'}});
    await page.waitForFunction(() => document.getElementById('stCeilNote').textContent.includes('設定が切'), null, {timeout: 3000});
    await postFake({screen_owner: {owner: 'button', standalone: 'NO_SOURCE'}});
    await page.waitForFunction(() => document.getElementById('stCeilNote').textContent.includes('通信なし'), null, {timeout: 3000});
    // 使っているとき（USE）は天井で止める表示になる
    await postFake({screen_owner: {owner: 'ui', standalone: 'USE'}});
    await page.waitForFunction(() => document.getElementById('stCeilNote').textContent.includes('止めます'), null, {timeout: 3000});
    // 持ち主が上部モジュールのときは、切・通信なしでも出さない
    await putStandalone(false);
    await postFake({screen_owner: null, other_owner: {name: 'ss', busy_label: '画像認識で操作中'}});
    await page.waitForTimeout(500);
    assert.ok(!(await note()).includes('使わない'), `持ち主が module なのに理由が出た: ${await note()}`);
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    stopKeeping();
    await postFake({screen_owner: null, other_owner: null});
    await putStandalone(true).catch(() => {});
    await cleanup();
  }
});

// 15: 設定の天井の閾値を保存すると中継され、判定に効く
test('15 設定の天井の閾値を保存すると昇降部へ中継され、判定に効く', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  const stopKeeping = keepCeiling();
  const watcher = observe();
  await watcher.opened;
  const margin = async () => (await (await fetch(`${BASE}/api/settings`)).json()).settings.ceiling_margin_mm;
  const restore = async () => {
    const got = await (await fetch(`${BASE}/api/settings`)).json();
    await fetch(`${BASE}/api/settings`, {
      method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(Object.assign({}, got.settings, {ceiling_margin_mm: 500})),
    });
  };
  try {
    await allowUp();
    assert.equal(await margin(), 500, '前提: 既定は 500');
    await page.click('#openSettings');
    await page.waitForSelector('#scSet.show');
    await page.click('#secList [data-sec="ceil"]');
    const input = page.locator('#stMargin');
    assert.equal(await input.inputValue(), '500', '欄に昇降部の値が出る');
    await input.fill('149');
    assert.equal(await page.locator('#saveCeil').isDisabled(), true, '149 は保存できない');
    await input.fill('3001');
    assert.equal(await page.locator('#saveCeil').isDisabled(), true, '3001 は保存できない');
    await input.fill('3000');
    assert.equal(await page.locator('#saveCeil').isDisabled(), false);
    await page.click('#saveCeil');
    await page.waitForTimeout(300);
    assert.equal(await margin(), 3000, '昇降部の値が変わった（中継された）');
    await page.click('#setBack');
    await page.waitForSelector('#stage');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#stage')).display !== 'none', null, {timeout: 3000});
    await pressUp(page);
    await watcher.waitFor((s) => s.reason === 'CEILING_NEAR', 2000, '設定の値で天井が近いと判定');
    await page.mouse.up();
    await restore();
    assert.equal(await margin(), 500);
    // ボタンの薄さは次の state で変わる。押せるのを待ってから押す（薄い間は押しても届かない）
    await page.waitForFunction(() => !document.querySelector('button[data-axis=lift_up]').classList.contains('dis'), null, {timeout: 3000});
    await pressUp(page);
    await watcher.waitFor((s) => s.lift.dir === 'up', 2000, '500 に戻すと上昇できる');
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    stopKeeping();
    watcher.close();
    await restore().catch(() => {});
    await cleanup();
  }
});

/* --- 16. 省電力の重ね表示 ----------------------------------------- */
test('16 省電力中は重ね表示を出し、押すと touch を送る（静止画のボタンも）', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  try {
    const result = await page.evaluate(() => {
      // `state.power` は WP-CAM-13 が入れる。ここでは届いた state を saving に差し替えて見る
      last_state = Object.assign({}, last_state, {power: {mode: 'saving'}});
      render();
      const cover = document.getElementById('powerCover');
      const visible = getComputedStyle(cover).display !== 'none';
      const text = cover.textContent;
      const sent = [];
      const original = send;
      send = (message) => { sent.push(message); original(message); };
      cover.click();
      document.getElementById('snapBtn').click();
      send = original;
      // 古いアプリ（state.power が無い）では何も出さない
      last_state = Object.assign({}, last_state, {power: null});
      render();
      const hidden = getComputedStyle(cover).display === 'none';
      return {visible, text, sent, hidden};
    });
    assert.equal(result.visible, true, '省電力中の重ね表示が出ていない');
    assert.ok(result.text.includes('省電力中'));
    assert.deepEqual(result.sent, [{t: 'touch'}, {t: 'touch'}], '重ね表示と静止画のボタンが touch を送っていない');
    assert.equal(result.hidden, true, 'state.power が無いのに重ね表示が出ている');
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    await cleanup();
  }
});

/* --- 17. 視点リセット（view_reset） ------------------ */
test('17 「視点リセット」で view_reset を送り、原点を取り直して 0° に戻る', async (browser) => {
  await postFake({io_lost: false});
  const stopCeiling = keepCeiling();
  const {page, errors, cleanup} = await openScreen(browser);
  try {
    const sent = await page.evaluate(() => {
      const out = [];
      const original = send;
      send = (message) => { out.push(message); original(message); };
      document.getElementById('viewReset').click();
      send = original;
      return out;
    });
    assert.deepEqual(sent, [{t: 'view_reset'}], 'ボタンが view_reset を送っていない');
    // 動き出すと札「視点を戻しています」が出る（サーバーは view_reset を state.view_reset で返す）
    await page.waitForFunction(() => last_state && last_state.view_reset && last_state.view_reset.status === 'MOVING', null, {timeout: 5000});
    const pill = await page.evaluate(() => document.getElementById('statePill').textContent);
    assert.equal(pill, '視点を戻しています');
    // 偽物は原点探しに時間がかかるので（yaw_home_dps 10 で最大 36 秒）、完了まで長めに待つ
    await page.waitForFunction(() => last_state.view_reset && last_state.view_reset.status === 'DONE' && last_state.view_reset.rehomed === true, null, {timeout: 60000});
    // DONE で rehomed が真になったら、映像の上に「原点を取り直しました」を 3 秒（その画面が MOVING を見ていたときだけ）
    await page.waitForFunction(() => document.getElementById('osdHome').textContent.includes('原点を取り直しました'), null, {timeout: 3000});
    // 原点を合わせたあとの向きは数で出ている
    const yaw = await page.evaluate(() => document.getElementById('osdY').textContent);
    assert.ok(!yaw.includes('—'), `原点を取ったあとに向きが出ていない: ${yaw}`);
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    stopCeiling();
    await cleanup();
  }
});

test('18 ARM_LINK は案内だけで確認のボタンも arm_confirm も無く、腕が出ていても警告は出さない', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  const KNOWN_BUTTONS = new Set(['openSettings', 'liftLink', 'snapBtn', 'guideBtn', 'zIn', 'zLvl', 'zOut', 'powerCover',
    'snapClose', 'snapZIn', 'snapZLvl', 'snapZOut', 'viewReset',
    'saveSpeed', 'saveCeil', 'saveBase', 'ylSave', 'setBack',
    'gotoStop', 'gotoGo', 'gotoBottom', 'secListBtn']);
  try {
    // 腕が出ていて通信が切れた（#4e）。高さは読めない（原点の前）
    await postFake({ceiling: {status: 'MEASURED', mm: 2600}});
    await postFake({arm: {attached: true, link: false, confirm: 4, out: null}, height_ok: false});
    await page.waitForFunction(() => last_state && last_state.lift.reason === 'ARM_LINK', null, {timeout: 3000});
    const bar = await page.evaluate(() => {
      const el = document.getElementById('band');
      const fault = document.getElementById('faultBox').textContent;
      return {text: el.textContent, shown: el.classList.contains('show'), fault};
    });
    assert.equal(bar.shown, true);
    assert.equal(bar.text, '測定機構と通信できません。昇降部の画面で確認してください');
    // 腕が出ていても「腕が出ています」の警告は出さない（2026-12-12）
    assert.ok(!bar.fault.includes('腕が出ています'), `腕の警告が出ている: ${bar.fault}`);
    // 確認のボタンは無く、どのボタンを押しても arm_confirm を送らない
    const result = await page.evaluate((known) => {
      const sent = [];
      const original = send;
      send = (message) => { sent.push(message); original(message); };
      const buttons = Array.from(document.querySelectorAll('button, [role=button], input[type=button], input[type=submit]'));
      const unknown = buttons.filter((b) => b.id && !known.includes(b.id) && !b.dataset.axis && !b.dataset.sec).map((b) => b.id || b.textContent);
      const unnamed = buttons.filter((b) => !b.id && !b.dataset.axis && !b.dataset.sec).map((b) => b.textContent);
      const visibleConfirm = buttons.filter((b) => /確認|はい|OK/.test(b.textContent) && getComputedStyle(b).display !== 'none')
        .map((b) => b.textContent);
      buttons.forEach((b) => b.click());
      send = original;
      return {sent, unknown, unnamed, visibleConfirm};
    }, Array.from(KNOWN_BUTTONS));
    assert.deepEqual(result.unknown, [], `知らないボタンがある: ${result.unknown}`);
    assert.deepEqual(result.unnamed, [], `名前の無いボタンがある: ${result.unnamed}`);
    assert.deepEqual(result.visibleConfirm, [], '確認のボタンを出してはいけない（昇降部の画面だけ）');
    assert.ok(!result.sent.some((m) => String(m.t).startsWith('arm')), `arm_confirm を送った: ${JSON.stringify(result.sent)}`);

    // 通信が切れていて out が true と残っていても、下段に「腕が出ています」は出さない
    await postFake({arm: {attached: true, link: false, confirm: null, out: true}, height_ok: false});
    await page.waitForFunction(() => last_state && last_state.arm && last_state.arm.link === false && last_state.arm.confirm === null, null, {timeout: 3000});
    const staleFault = await page.evaluate(() => document.getElementById('faultBox').textContent);
    assert.ok(!staleFault.includes('腕が出ています'), `link: false で腕の警告が出ている: ${staleFault}`);
    // 通信できていて腕が出ている・原点の前でも、下段に「腕が出ています」は出さない
    await postFake({arm: {attached: true, link: true, confirm: null, out: true}, height_ok: false});
    await page.waitForFunction(() => last_state && last_state.arm && last_state.arm.link === true, null, {timeout: 3000});
    const armFault = await page.evaluate(() => document.getElementById('faultBox').textContent);
    assert.ok(!armFault.includes('腕が出ています'), `腕が出ていますが出ている: ${armFault}`);
    // 高さが読めても出さない
    await postFake({height_ok: true});
    await page.waitForFunction(() => last_state.lift.height_ok === true, null, {timeout: 3000});
    const plain = await page.evaluate(() => document.getElementById('faultBox').textContent);
    assert.ok(!plain.includes('腕が出ています'), `腕が出ていますが出ている: ${plain}`);
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    await postFake({arm: null, height_ok: true}).catch(() => {});
    await cleanup();
  }
});

/* --- 19. 目標の高さへで着いて送るのをやめる ---------------------------------- */
test('19 「目標の高さへ」で昇降部が目標に着いて送るのをやめる（床からの値で送る）', async (browser) => {
  await allowUp(700); // 床からは 3155（既定の下端 2455）
  const stopCeiling = keepCeiling();
  const {page, cleanup} = await openScreen(browser);
  const watcher = observe();
  await watcher.opened;
  try {
    await page.fill('#gotoTarget', '3185'); // 床から 3185 = 下端から 730（上端 845 より下）
    await page.click('#gotoGo');
    const arrived = await watcher.waitFor(
      (s) => s.lift_goto && s.lift_goto.status === 'ARRIVED', 15000, '目標に着く');
    assert.equal(arrived.lift_goto.status, 'ARRIVED');
    await page.waitForFunction(
      () => document.getElementById('band').textContent.includes('着きました')
        || document.getElementById('band').classList.contains('show'), null, {timeout: 3000});
    const stopDisabled = await page.evaluate(() => document.getElementById('gotoStop').classList.contains('dis'));
    assert.equal(stopDisabled, true, '着いたら停止が押せなくなる（送るのをやめた）');
    const stopped = await watcher.waitFor((s) => s.lift.dir === 'stop', 3000, '着いたら止まる');
    assert.equal(stopped.lift.dir, 'stop');
  } finally {
    watcher.close();
    stopCeiling();
    await cleanup();
  }
});

/* --- 20. 下端へで下端に着いてやめる -------------------------------------------- */
test('20 「下端へ」で下端に着いてやめる', async (browser) => {
  await postFake({ceiling: {status: 'MEASURED', mm: 2600}, height_mm: 300, bottom: false});
  const stopCeiling = keepCeiling();
  const {page, cleanup} = await openScreen(browser);
  const watcher = observe();
  await watcher.opened;
  try {
    await page.click('#gotoBottom');
    await watcher.waitFor((s) => s.lift_goto && s.lift_goto.status === 'ARRIVED', 15000, '下端に着く');
    // 下端に着くと下降は止まる。偽の昇降部は bottom=true のとき下降で止まる
  } finally {
    watcher.close();
    stopCeiling();
    await cleanup();
  }
});

/* --- 21. 途中で別の画面が hold して取って代わる -------------------------------- */
test('21 途中で別の画面が hold すると前の lift_goto は PREEMPTED になる', async (browser) => {
  await postFake({ceiling: {status: 'MEASURED', mm: 2600}, height_mm: 500, bottom: false});
  const stopCeiling = keepCeiling();
  const {page, cleanup} = await openScreen(browser);
  const watcher = observe();
  await watcher.opened;
  try {
    await page.fill('#gotoTarget', '3255'); // 床から 3255 = 下端から 800（上昇。上端 845 より下）
    await page.click('#gotoGo');
    await watcher.waitFor((s) => s.lift_goto && s.lift_goto.status === 'MOVING', 5000, 'goto 開始');
    // 別の画面が上昇の hold を押す
    const other = observe();
    await other.opened;
    await other.close();
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res) => ws.addEventListener('open', res));
    ws.send(JSON.stringify({t: 'hold', axis: 'lift_down', speed: 30}));
    const preempt = await watcher.waitFor(
      (s) => s.lift_goto && s.lift_goto.status === 'NOT_ARRIVED' && s.lift_goto.reason === 'PREEMPTED',
      5000, 'hold に取って代わる');
    assert.equal(preempt.lift_goto.reason, 'PREEMPTED');
    ws.close();
  } finally {
    watcher.close();
    stopCeiling();
    await cleanup();
  }
});

/* --- 22. 設定の「ヨーの原点取りのセンサ」（spec §2.4） ------------ */
test('22 設定のヨーの原点取りのセンサ: 保存で PUT が通り GET で同じ値が返り、今の値は state で変わる', async (browser) => {
  const yawLine = async () => (await (await fetch(`${BASE}/api/yaw_line`)).json());
  const before = await yawLine();
  await fetch(`${BASE}/api/yaw_line`, {
    method: 'PUT', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({on_raw: 600, off_raw: 400}),
  });
  const {page, cleanup} = await openScreen(browser);
  const puts = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().includes('/api/yaw_line')) puts.push(request.url());
  });
  try {
    await page.click('#openSettings');
    await page.waitForSelector('#scSet.show');
    await page.click('#secList [data-sec="yaw"]');
    await page.waitForFunction(() => last_state && typeof last_state.yaw_line_raw === 'number' && document.getElementById('ylNow').textContent === String(last_state.yaw_line_raw), null, {timeout: 3000});
    const live = await page.evaluate(() => ({now: document.getElementById('ylNow').textContent, white: document.getElementById('ylWhite').textContent}));
    assert.equal(live.now, String(await page.evaluate(() => last_state.yaw_line_raw)), '今の値が state の値と一致する');
    assert.equal(live.white, await page.evaluate(() => (last_state.yaw_line ? '白' : '黒')), '白かどうかが state と一致する');
    await page.waitForFunction(() => document.getElementById('ylOn').value === '600', null, {timeout: 3000});
    assert.equal(await page.locator('#ylOff').inputValue(), '400');
    assert.equal(await page.locator('#ylSave').isDisabled(), true, '同じ値は保存できない');
    assert.match(await page.locator('#ylErr').innerText(), /今の保存値と同じ/, '理由が出ている');
    await page.fill('#ylOn', '1024');
    assert.equal(await page.locator('#ylSave').isDisabled(), true, '1024 は保存できない');
    assert.match(await page.locator('#ylErr').innerText(), /0〜1023/, '範囲の理由が出ている');
    await page.fill('#ylOn', '500');
    await page.fill('#ylOff', '500');
    assert.equal(await page.locator('#ylSave').isDisabled(), true, '同じ値同士は保存できない');
    await page.fill('#ylOn', '700');
    await page.fill('#ylOff', '300');
    assert.equal(await page.locator('#ylSave').isDisabled(), false);
    await page.click('#ylSave');
    await page.waitForFunction(async () => {
      const body = await (await fetch('/api/yaw_line')).json();
      return body.on_raw === 700 && body.off_raw === 300;
    }, null, {timeout: 3000});
    assert.ok(puts.length >= 1, `PUT /api/yaw_line を送っている（${puts.length}）`);
    assert.equal(await page.locator('#ylSave').isDisabled(), true, '保存したあとは同じ値なので無効');
    const after = await yawLine();
    assert.equal(after.on_raw, 700, 'GET で保存した on_raw が返る');
    assert.equal(after.off_raw, 300, 'GET で保存した off_raw が返る');
  } finally {
    await cleanup();
    await fetch(`${BASE}/api/yaw_line`, {
      method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({on_raw: before.on_raw, off_raw: before.off_raw}),
    });
  }
});

/* --- 23. スティックで look を送り続けて release_look でやめる（ui-th §2） ------------ */
test('23 スティックで look を送り続け、離すと release_look でやめる', async (browser) => {
  await allowUp();
  const stopCeiling = keepCeiling();
  const {page, errors, cleanup} = await openScreen(browser);
  const watcher = observe();
  await watcher.opened;
  try {
    const sent = await page.evaluate(() => {
      window.__sent = [];
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) { window.__sent.push(String(data)); return send.call(this, data); };
      return true;
    });
    assert.equal(sent, true);
    const stickBox = await page.locator('#stick').boundingBox();
    const cx = stickBox.x + stickBox.width / 2;
    const cy = stickBox.y + stickBox.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + stickBox.width * 0.45, cy, {steps: 3}); // 右に倒す
    await watcher.waitFor((s) => s.look && s.look.yaw_dps < 0, 2000, 'スティックで look が効く（右に倒すと右へ回る: yaw_dps は正が左）');
    await page.mouse.up();
    // 離したあと、state.look が 0 に戻る（release_look かタイムアウトで止まる）
    await watcher.waitFor((s) => s.look && s.look.yaw_dps === 0 && s.look.pitch_dps === 0, 2000, '離すと look が 0 になる');
    await page.waitForTimeout(300);
    const wire = await page.evaluate(() => window.__sent);
    assert.ok(wire.some((t) => t.includes('"t":"look"')), `look を送っていない（${JSON.stringify(wire)}）`);
    assert.ok(wire.some((t) => t.includes('"t":"release_look"')), `release_look を送っていない（${JSON.stringify(wire)}）`);
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    watcher.close();
    stopCeiling();
    await cleanup();
  }
});

/* --- 24. 十字（localStorage）とピッチ逆転（ui-th §2・§5） ------------ */
test('24 十字とピッチ逆転（端末ごとの localStorage）が効く', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  const watcher = observe();
  await watcher.opened;
  try {
    // 十字に切り替える: スティックが消え、十字が現れる（localStorage を読む）
    await page.evaluate(() => {
      window.localStorage.setItem('hve.camControl', 'pad');
      window.localStorage.setItem('hve.pitchInvert', '1');
    });
    await page.reload();
    await page.waitForFunction(() => typeof last_state !== 'undefined' && last_state && typeof last_state.clients === 'number', null, {timeout: 5000});
    const ctl = await page.evaluate(() => ({
      stickVisible: getComputedStyle(document.getElementById('stickWrap')).display !== 'none',
      padVisible: getComputedStyle(document.getElementById('pad')).display !== 'none',
    }));
    assert.equal(ctl.stickVisible, false, '十字に切り替えてもスティックが出ている');
    assert.equal(ctl.padVisible, true, '十字が現れていない');
    // ▲を押すと、逆転しているので pitch_dps が負になる
    const box = await page.locator('[data-axis=pitch_up]').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await watcher.waitFor((s) => s.look && s.look.pitch_dps < 0, 2000, '逆転で pitch_dps が負になる');
    await page.mouse.up();
    await watcher.waitFor((s) => s.look && s.look.pitch_dps === 0, 2000, '離すと pitch が 0 になる');
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    watcher.close();
    await cleanup();
  }
});

/* --- 25. 床からの高さとトグル（入力欄主体・下端で押せる・停止は移動中だけ） ------------ */
test('25 床からの高さで送り、下端でも「目標の高さへ」が押せて、停止は移動中だけ押せる', async (browser) => {
  await postFake({ceiling: {status: 'MEASURED', mm: 2600}, height_mm: 0, bottom: true});
  const stopCeiling = keepCeiling();
  const {page, errors, cleanup} = await openScreen(browser);
  const watcher = observe();
  await watcher.opened;
  try {
    // 高さの表示は床から 2455（既定の下端でのカメラの高さ。2026-12-07 に 1800 から）
    assert.ok((await page.locator('#height').innerText()).includes('2455'), '床からの高さが出ていない');
    // 止まっている間は「停止する」が押せない
    assert.equal(
      await page.evaluate(() => document.getElementById('gotoStop').classList.contains('dis')),
      true, '止まっているのに停止が押せる');
    // 下端にいても、入力欄の値（床から 3055）で「目標の高さへ」が押せる
    await page.fill('#gotoTarget', '3055');
    const ready = await page.evaluate(() => ({
      can: document.getElementById('gotoGo').classList.contains('can'),
      dis: document.getElementById('gotoGo').classList.contains('dis'),
    }));
    assert.equal(ready.dis, false, '下端で目標の高さへが押せない');
    assert.equal(ready.can, true, '押せる側が塗られていない（.can）');
    // 同じ高さは押せない
    await page.fill('#gotoTarget', '2455');
    const same = await page.evaluate(() => document.getElementById('gotoGo').classList.contains('dis')
      && document.getElementById('gotoGo').dataset.why);
    assert.ok(typeof same === 'string' && same.length > 0, '同じ高さなのに目標へが押せる');
    // 床からの値で target_mm を送る（3055-2455=600）
    await page.fill('#gotoTarget', '3055');
    const sent = await page.evaluate(() => {
      window.__sent = [];
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) { window.__sent.push(String(data)); return send.call(this, data); };
      document.getElementById('gotoGo').click();
      return window.__sent;
    });
    const gotoMsg = sent.filter((t) => t.includes('"lift_goto"')).map((t) => JSON.parse(t));
    assert.ok(gotoMsg.length >= 1, `lift_goto を送っていない（${JSON.stringify(sent)}）`);
    assert.equal(gotoMsg[0].target_mm, 600, `床からの 3055 をそのまま target_mm で送っている（${gotoMsg[0].target_mm}）`);
    // 動き出すと「停止する」が押せるようになる
    await page.waitForFunction(() => document.getElementById('gotoStop').classList.contains('can'), null, {timeout: 3000});
    // 昇降の判定が止まるまで待つ（着いたか下端へ）
    await watcher.waitFor((s) => s.lift.dir === 'stop', 15000, '動き終わる');
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    watcher.close();
    stopCeiling();
    await cleanup();
  }
});

/* --- 26. 押せないボタンを押すと理由の吹き出しが出る ------------ */
test('26 押せないボタンを押すと理由の吹き出しが出る', async (browser) => {
  await postFake({ceiling: {status: 'MEASURED', mm: 2600}, height_mm: 0, bottom: true});
  const stopCeiling = keepCeiling();
  const stopBottom = keepBottom();
  const {page, errors, cleanup} = await openScreen(browser);
  try {
    // 下端では下降が押せない（最初の state が届くまで待つ。プローブが来る前は薄くない）
    // 全体を実行しているときは接続が重く、state が届くのが遅いことがあるので先に `bottom` を待つ
    try {
      await page.waitForFunction(() => last_state && last_state.lift && last_state.lift.bottom === true, null, {timeout: 10000});
    } catch (e) {
      const dump = await page.evaluate(() => JSON.stringify({state: last_state, title: document.title, ws: typeof socket !== 'undefined' ? socket.readyState : 'no-socket'})).catch(() => '(取得できない)');
      throw new Error(`下端の state が届かない: ${dump}`);
    }
    await page.waitForFunction(() => document.querySelector('button[data-axis=lift_down]').classList.contains('dis'), null, {timeout: 3000});
    await page.click('[data-axis=lift_down]');
    await page.waitForTimeout(200);
    const why = await page.evaluate(() => {
      const el = document.querySelector('.why');
      return el ? el.textContent : null;
    });
    assert.ok(why && why.includes('押せません') && why.includes('下端'), `理由の吹き出しが出ていない: ${why}`);
    // 停止は押せないときも理由を出す
    await page.click('#gotoStop');
    await page.waitForTimeout(200);
    const why2 = await page.evaluate(() => {
      const el = document.querySelector('.why');
      return el ? el.textContent : null;
    });
    assert.ok(why2 && why2.includes('押せません'), `停止の理由が出ていない: ${why2}`);
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    stopCeiling();
    stopBottom();
    await cleanup();
  }
});

/* --- 27. 上昇ボタンは緑で塗らない（spec §0.1） ------------ */
test('27 上昇ボタンは緑で塗らない（押している間だけ動くボタンは塗らず太い縁）', async (browser) => {
  await allowUp();
  const stopCeiling = keepCeiling();
  const {page, errors, cleanup} = await openScreen(browser);
  try {
    const style = await page.evaluate(() => {
      const up = document.querySelector('[data-axis=lift_up]');
      const down = document.querySelector('button[data-axis=lift_down]');
      return {
        upBg: getComputedStyle(up).backgroundColor,
        downBg: getComputedStyle(down).backgroundColor,
        upBorder: getComputedStyle(up).borderWidth,
        upClasses: up.className,
      };
    });
    assert.notEqual(style.upBg, 'rgb(31, 122, 53)', '上昇ボタンが緑で塗られている');
    assert.notEqual(style.downBg, 'rgb(31, 122, 53)', '下降ボタンが緑で塗られている');
    assert.ok(!/go\b/.test(style.upClasses), '上昇ボタンに「押すと動く＝緑」のクラスが付いている');
    // 「目標の高さへ」（押すと動く）は verde の .can で塗られる
    await page.fill('#gotoTarget', '3200'); // 上端 3300（既定）の範囲内（WP-LIFT-27 から範囲に上限がある）
    const goBg = await page.evaluate(() => getComputedStyle(document.getElementById('gotoGo')).backgroundColor);
    assert.equal(goBg, 'rgb(31, 122, 53)', '押せる側の「目標の高さへ」が緑で塗られていない');
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    stopCeiling();
    await cleanup();
  }
});

/* --- 28. camera_base_mm = 0（範囲の内側）で目標 500 を送ると target_mm 500 が届く --- */
test('28 base が 0 のとき床から 500 の目標で target_mm 500 を送る（0 が既定に化けない）', async (browser) => {
  await putBase(0);
  await allowUp(1200);
  const stopCeiling = keepCeiling();
  const {page, errors, cleanup} = await openScreen(browser);
  const watcher = observe();
  await watcher.opened;
  try {
    const baseNow = async () => (await (await fetch(`${BASE}/api/settings`)).json()).settings.camera_base_mm;
    assert.equal(await baseNow(), 0, '前提: base は 0');
    await page.waitForFunction(() => document.getElementById('height').textContent.includes('1200'), null, {timeout: 5000});
    await page.fill('#gotoTarget', '500');
    await page.click('#gotoGo');
    const sent = await watcher.waitFor(
      (s) => s.lift_goto && s.lift_goto.mode === 'target' && s.lift_goto.target_mm === 500, 5000, '目標へ送る');
    // base 0 を既定 2455 に化けさせると target_mm は -1955 になる
    assert.equal(sent.lift_goto.target_mm, 500, 'base 0 で target_mm は入力そのもの');
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    watcher.close();
    stopCeiling();
    await putBase(2455).catch(() => {});
    await cleanup();
  }
});

/* --- 29. スティックでピッチ逆転（ui-th §2・spec §1.8） ------------ */
test('29 スティックを上へ倒すと、逆転では look の pitch_dps が負になる（十字でない経路で縛る）', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  const watcher = observe();
  await watcher.opened;
  try {
    await page.evaluate(() => {
      window.localStorage.setItem('hve.pitchInvert', '1');
      window.localStorage.setItem('hve.camControl', 'stick');
    });
    await page.reload();
    await page.waitForFunction(() => typeof last_state !== 'undefined' && last_state && typeof last_state.clients === 'number', null, {timeout: 5000});
    await page.evaluate(() => {
      window.__sent = [];
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) { window.__sent.push(String(data)); return send.call(this, data); };
    });
    const stickBox = await page.locator('#stick').boundingBox();
    const cx = stickBox.x + stickBox.width / 2;
    const cy = stickBox.y + stickBox.height / 2;
    // Arduino 応答なしの間は十字もスティックも無効になる（camBlocked）。戻るまで待つ
    await watcher.waitFor((s) => s.reason !== 'IO_LOST', 5000, 'IO_LOST から戻る');
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx, cy - stickBox.height * 0.45, {steps: 3}); // 上に倒す
    await watcher.waitFor((s) => s.look && s.look.pitch_dps < 0, 2000, '逆転で pitch_dps が負になる');
    const wire = await page.evaluate(() => window.__sent);
    const lookTexts = wire.filter((t) => t.includes('"t":"look"'));
    const look = JSON.parse(lookTexts[lookTexts.length - 1]);
    assert.ok(look.pitch_dps < 0, `WS の look の pitch_dps が負でない（逆転が効いていない）: ${look.pitch_dps}`);
    await page.mouse.up();
    await watcher.waitFor((s) => s.look && s.look.pitch_dps === 0, 2000, '離すと pitch が 0 になる');
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    watcher.close();
    await cleanup();
  }
});

/* --- 30. スティックの look が送り続ける（ui-th §2） ------------ */
test('30 スティックを倒したまま hold_timeout_ms より長く保つと look が繰り返し届く', async (browser) => {
  await allowUp();
  const stopCeiling = keepCeiling();
  const {page, errors, cleanup} = await openScreen(browser);
  const watcher = observe();
  await watcher.opened;
  try {
    await page.evaluate(() => {
      window.__sent = [];
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) { window.__sent.push({at: Date.now(), data: String(data)}); return send.call(this, data); };
    });
    const stickBox = await page.locator('#stick').boundingBox();
    const cx = stickBox.x + stickBox.width / 2;
    const cy = stickBox.y + stickBox.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + stickBox.width * 0.45, cy, {steps: 3}); // 右に倒す
    await watcher.waitFor((s) => s.look && s.look.yaw_dps < 0, 2000, 'スティックで look が効く（右に倒すと右へ回る: yaw_dps は正が左）');
    // hold_timeout_ms（400 ms）より長く保つ。この間 state.look が 0 に戻ってはいけない
    // （接続が重いと 1 回分の state が遅れることがあるので、連続で 0 が続いたときだけ失敗とする）
    const deadline = Date.now() + 1500;
    let zeroRun = 0;
    let zeroed = false;
    while (Date.now() < deadline) {
      const latest = watcher.latest();
      if (latest && latest.look && latest.look.yaw_dps === 0) {
        zeroRun += 1;
        if (zeroRun >= 3) { zeroed = true; break; }
      } else {
        zeroRun = 0;
      }
      await page.waitForTimeout(100);
    }
    assert.equal(zeroed, false, '押し続けているのに state.look が 0 に戻った（繰り返し送っていない）');
    const wire = await page.evaluate(() => window.__sent);
    const looks = wire.filter((m) => m.data.includes('"t":"look"'));
    assert.ok(looks.length >= 3, `look が繰り返し届いていない（${looks.length} 件）`);
    await page.mouse.up();
    await watcher.waitFor((s) => s.look && s.look.yaw_dps === 0, 2000, '離すと look が 0 になる');
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    watcher.close();
    stopCeiling();
    await cleanup();
  }
});

/* --- 31. 上端でのカメラの高さ（WP-LIFT-27。差 99 は保存不可・100 は可・速度保存に高さを載せない・目標範囲） --- */
test('31 高さの差 99 は保存できず 100 から保存でき、速度の保存は高さを載せず、目標の範囲は上端まで', async (browser) => {
  const putHeights = async (baseMm, topMm) => {
    const got = await (await fetch(`${BASE}/api/settings`)).json();
    const response = await fetch(`${BASE}/api/settings`, {
      method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(Object.assign({}, got.settings, {camera_base_mm: baseMm, camera_top_mm: topMm})),
    });
    if (!response.ok) throw new Error(`PUT /api/settings が ${response.status}`);
  };
  const heightsNow = async () => {
    const s = (await (await fetch(`${BASE}/api/settings`)).json()).settings;
    return {base: s.camera_base_mm, top: s.camera_top_mm};
  };
  await putHeights(2455, 3300);
  const stopCeiling = keepCeiling();
  const {page, errors, cleanup} = await openScreen(browser);
  try {
    assert.deepEqual(await heightsNow(), {base: 2455, top: 3300}, '前提: 既定の高さ');
    await page.click('#openSettings');
    await page.waitForSelector('#scSet.show');
    await page.click('#secList [data-sec="height"]');
    const topInput = page.locator('#stTop');
    assert.equal(await topInput.inputValue(), '3300', '上端の欄に昇降部の値が出る');
    const note = await page.locator('#stTopNote').textContent();
    assert.ok(note.includes('上端は下端から 845 mm'), `差の添え書き: ${note}`);
    assert.ok(note.includes('機械の上端より手前の値にする'), `警告の添え書き: ${note}`);
    await topInput.fill('2554'); // 下端 2455 から差 99
    assert.equal(await page.locator('#saveBase').isDisabled(), true, '差 99 は保存できない');
    await topInput.fill('2555'); // 差 100
    assert.equal(await page.locator('#saveBase').isDisabled(), false, '差 100 は保存できる');
    await page.click('#saveBase');
    await page.waitForFunction(
      () => document.getElementById('stTop').value === '2555', null, {timeout: 3000});
    assert.deepEqual(await heightsNow(), {base: 2455, top: 2555}, '保存したら昇降部の値が変わる（中継）');
    // 速度の保存は PUT に高さを載せない（画面の fetch を数える）
    await page.click('#secList [data-sec="speed"]');
    await page.evaluate(() => {
      window.__puts = [];
      const original = window.fetch;
      window.fetch = (url, options) => {
        if (String(url).includes('/api/settings') && options && options.method === 'PUT') {
          window.__puts.push(String(options.body));
        }
        return original(url, options);
      };
    });
    await page.click('#saveSpeed');
    await page.waitForTimeout(400);
    const puts = await page.evaluate(() => window.__puts);
    assert.equal(puts.length, 1, '速度の保存で PUT が 1 回');
    const speedBody = JSON.parse(puts[0]);
    assert.equal('camera_top_mm' in speedBody, false, '速度の保存に上端を載せない');
    assert.equal('camera_base_mm' in speedBody, false, '速度の保存に下端を載せない');
    assert.deepEqual(await heightsNow(), {base: 2455, top: 2555}, '速度の保存で高さは変わらない');
    // 目標の範囲は床からの camera_top_mm まで（2555 を超えると押せない）
    await page.click('#setBack');
    await page.waitForSelector('#stage');
    await allowUp(0);
    await page.fill('#gotoTarget', '3000');
    await page.waitForTimeout(300);
    const can3000 = await page.evaluate(() => document.getElementById('gotoGo').classList.contains('can'));
    assert.equal(can3000, false, '上端 2555 を超える目標は押せない');
    await page.fill('#gotoTarget', '2555');
    await page.waitForTimeout(300);
    const can2555 = await page.evaluate(() => document.getElementById('gotoGo').classList.contains('can'));
    assert.equal(can2555, true, '上端ちょうどの目標は押せる');
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    stopCeiling();
    await putHeights(2455, 3300).catch(() => {});
    await cleanup();
  }
});

/* --- 32. 設定を開くたびに取り直す（別の画面が下げた上端を古い画面が戻さない。取り直し失敗時は保存できない） --- */
test('32 設定を開くたびに高さを取り直し、古い上端へ戻さず、取れないときは保存できない', async (browser) => {
  const putHeights = async (baseMm, topMm) => {
    const got = await (await fetch(`${BASE}/api/settings`)).json();
    const response = await fetch(`${BASE}/api/settings`, {
      method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(Object.assign({}, got.settings, {camera_base_mm: baseMm, camera_top_mm: topMm})),
    });
    if (!response.ok) throw new Error(`PUT /api/settings が ${response.status}`);
  };
  await putHeights(2455, 3300);
  const {page, errors, cleanup} = await openScreen(browser);
  try {
    await page.waitForFunction(
      () => typeof current_settings !== 'undefined' && current_settings && current_settings.camera_top_mm === 3300,
      null, {timeout: 5000});
    // ページを開いたあと、別の画面（PUT で直接）が上端を下げる
    await putHeights(2455, 3000);
    const puts = [];
    page.on('request', (request) => {
      if (request.method() === 'PUT' && request.url().includes('/api/settings')) puts.push(request.postData());
    });
    await page.click('#openSettings');
    await page.waitForSelector('#scSet.show');
    await page.click('#secList [data-sec="height"]');
    // 取り直しの返事で欄が新しい値になり、編集できるようになる
    await page.waitForFunction(
      () => document.getElementById('stTop').value === '3000' && !document.getElementById('stTop').disabled,
      null, {timeout: 5000});
    await page.fill('#stBase', '2400'); // 下端だけ変える
    assert.equal(await page.locator('#saveBase').isDisabled(), false, '取り直しのあとは保存できる');
    await page.click('#saveBase');
    await page.waitForTimeout(600);
    assert.ok(puts.length >= 1, '高さの保存で PUT が出る');
    const heightPut = JSON.parse(puts[puts.length - 1]);
    assert.equal(heightPut.camera_top_mm, 3000, '古い上端 3300 へ戻さず、取り直した値で送る');
    assert.equal(heightPut.camera_base_mm, 2400);
    // 取り直しが失敗したときは欄も保存も無効で、理由が出る
    await page.evaluate(() => {
      const original = window.fetch;
      window.fetch = (url, options) => {
        const method = (options && options.method) || 'GET';
        if (String(url).includes('/api/settings') && method === 'GET') {
          return Promise.resolve(new Response('{}', {status: 503}));
        }
        return original(url, options);
      };
    });
    await page.click('#setBack');
    await page.waitForSelector('#stage');
    await page.click('#openSettings');
    await page.waitForSelector('#scSet.show');
    await page.click('#secList [data-sec="height"]');
    await page.waitForFunction(
      () => document.getElementById('saveBase').disabled
        && document.getElementById('stBase').disabled
        && document.getElementById('stHeightNote').textContent.includes('昇降部から取れないため保存できません'),
      null, {timeout: 5000});
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    await putHeights(2455, 3300).catch(() => {});
    await cleanup();
  }
});

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox'],
  });
  let failed = 0;
  // ONLY=16,17,23 のように番号で絞れる（Windows などで全部を通すと時間がかかるとき）
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
  for (const {name, body} of tests) {
    if (only && !only.includes(name.split(' ')[0])) continue;
    try {
      await body(browser);
      console.log(`OK ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`NG ${name}`);
      console.log(`   ${String(error.message).split('\n').join('\n   ')}`);
    }
  }
  await browser.close();
  console.log(`${tests.length - failed}/${tests.length} OK`);
  process.exit(failed ? 1 : 0);
})();
