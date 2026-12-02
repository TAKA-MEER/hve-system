// 使い方: node camera/web/tests/browser_paths.js [http://127.0.0.1:18000/]
//   playwright が require できないときは PLAYWRIGHT_PATH=<.../node_modules/playwright> を付ける。
//   ブラウザは既定で /usr/bin/google-chrome（CHROME_PATH で変更）。
//   ONLY=16,17 で番号を絞れる。
//   先に `python -m hve_camera --fake --port 18000` を立てておく。
//
// ブラウザの「経路」を通す試験（brief WP-UI-01 §2 試験）。
// 1. 上昇ボタンを押している間 state.lift.dir が up、離すと stop に戻る
// 2. 上昇ボタンを押したままページを閉じると、別の画面から見て昇降が止まる
// 3. 設定で不正値（下限 > 上限）を入れると保存されない
// 4. ズームの「＋」で state.zoom が 1.5 になり、映像の <img> の大きさは変わらない
// 5. 映像が無いときと途絶えたとき「映像がありません」が見え、壊れた画像（アイコン・alt 文字）が見えない
//    ※5 は `hve_video` を立てて**いない**ときに始める（試験の中で立てたり止めたりする）
// 純関数の試験（web.test.js）ではこの 4 本の経路は縛れないので、ブラウザで通す。
// 11: 確かめの失敗が 1 回では出さない（WP-UI-03）。
// 6〜9: 上端の検知の表示・IO_LOST の文言・静止画（WP-UI-02）。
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

/** 上昇できる状態へそろえる（天井の ok が false のあいだは上昇しない） */
async function allowUp(height = 1200) {
  await postFake({ceiling: {status: 'MEASURED', mm: 2600}, height_mm: height, bottom: false});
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
          dir: latest.lift && latest.lift.dir, reason: latest.reason, zoom: latest.zoom,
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
    () => document.getElementById('bClients').textContent.trim() !== '端末 —',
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
  const box = await page.locator('[data-axis=lift_up]:not(input)').boundingBox();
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
    await page.waitForSelector('#settings.show');
    await page.fill('#stBody tr[data-key="lift_up"] input[data-f="min"]', '70');
    assert.equal(await page.locator('#stSave').isDisabled(), true, '保存ボタンが無効');
    assert.match(await page.locator('#stErr').innerText(), /下限 ≦ 初期値 ≦ 上限/, '理由が出ている');
    await page.locator('#stSave').click({force: true}).catch(() => {}); // 無効でも押してみる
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
      assert.equal(
        await page.evaluate(() => getComputedStyle(document.getElementById('videoImage')).visibility),
        'hidden');
      // 隠すのは `<img>` だけ（高さ・ピッチの OSD は出す）
      assert.equal(await page.locator('#osdH').isVisible(), true, '高さの OSD が見えない');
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

/* --- 6. 上端の検知・IO_LOST・静止画 ------------------------------------------ */
test('6 top_detect が false のあいだ「上端が未設定（開発中）」が見える（偽の昇降部は false）', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  try {
    const badge = page.locator('#bTop');
    await badge.waitFor({state: 'visible', timeout: 3000});
    assert.equal((await badge.innerText()).trim(), '上端が未設定（開発中）');
    // 持ち主・昇降部の画面の数も state から出ている（偽の昇降部は持ち主なし・0 台）
    assert.match(await page.locator('#bOwner').innerText(), /^持ち主 /);
    assert.equal((await page.locator('#bLiftUi').innerText()).trim(), '昇降部の画面 0');
    // 偽の昇降部は IP を持たないのでリンクは出さない
    assert.equal(await page.locator('#bLiftLink').isVisible(), false);
    assert.deepEqual(errors, []);
  } finally {
    await cleanup();
  }
});

test('7 IO_LOST のとき停止の帯に文言が出る', async (browser) => {
  await postFake({io_lost: true});
  const {page, cleanup} = await openScreen(browser);
  try {
    const bar = page.locator('#stopbar');
    await bar.waitFor({state: 'visible', timeout: 3000});
    assert.equal((await bar.innerText()).trim(),
      'Arduino から応答がありません。ヨー・ピッチ・天井の測定が使えません');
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
    assert.equal(await page.locator('[data-axis=lift_up]').isVisible(), true);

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
    await page.locator('#snapMsg').waitFor({state: 'visible', timeout: 3000});
    assert.equal((await page.locator('#snapMsg').innerText()).trim(), '静止画を取得できません');
    assert.equal(await page.locator('#snapImage').isVisible(), false);
  } finally {
    await cleanup();
  }
});

/* --- 10. 止まっている間の天井のバッジと上昇ボタン（2026-10-07 実機） ------------------ */
test('10 止まっている間も天井のバッジは自分で測った値を出し、上昇ボタンは薄くならない', async (browser) => {
  const stopKeep = keepCeiling();
  const {page, errors, cleanup} = await openScreen(browser);
  try {
    await allowUp();
    await page.waitForFunction(
      () => document.getElementById('bCeil').textContent.includes('2600'), null, {timeout: 3000});
    assert.equal((await page.locator('#bCeil').innerText()).trim(), '天井 2600 mm');
    assert.equal(
      await page.locator('[data-axis=lift_up]').evaluate((el) => el.classList.contains('blocked')),
      false, '止まっているだけで上昇ボタンを薄くしない');
    assert.deepEqual(errors, []);
  } finally {
    stopKeep();
    await cleanup();
  }
});

/* --- 11. 確かめ（fetch）の失敗が 1 回では「映像がありません」を出さない（WP-UI-03） ---------- */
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

/* --- 12〜13. 静止画の拡大・移動（WP-UI-04。その端末の中だけ） ---------------------- */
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
  const box = await page.locator('#snapshot').boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx / 2, cy + dy / 2, {steps: 3});
  await page.mouse.move(cx + dx, cy + dy, {steps: 3});
  await page.mouse.up();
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
    // 1 倍ではずれない
    await drag(page, 80, 50);
    let rect = await snapRect(page);
    assert.equal(rect.x, 0, '1 倍でドラッグすると静止画がずれた（x）');
    assert.equal(rect.y, 0, '1 倍でドラッグすると静止画がずれた（y）');

    // 4 倍にして左上へ大きくずらす: 端で止まる
    for (let i = 0; i < 6; i += 1) await page.click('#snapZIn');
    assert.equal((await snapRect(page)).scale, 4);
    await drag(page, 40, 30);
    rect = await snapRect(page);
    assert.ok(rect.x > 0 && rect.y > 0, `右下へ引いたぶんずれる（${rect.x},${rect.y}）`);
    await drag(page, 3000, 3000);
    const far = await snapRect(page);
    const box = await page.locator('#snapshot').boundingBox();
    const fitted = Math.min(box.width / 4, box.height / 3);        // 4:3 の絵が contain で収まる大きさ（1 倍）
    const limitX = Math.max(0, (fitted * 4 * 4 - box.width) / 2);
    const limitY = Math.max(0, (fitted * 3 * 4 - box.height) / 2);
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

// 14: 単体の操作（昇降部の画面・物理ボタン）が持ち主で天井を使わないときだけ、天井のバッジに理由が出る
//     （WP-CAM-11。render の呼び出し側を縛る。純関数の試験では届かない）
test('14 単体の操作が持ち主で天井を使わないとき、天井のバッジに理由が出る', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  const stopKeeping = keepCeiling();
  const badge = async () => (await page.locator('#bCeil').innerText()).trim();
  const waitBadge = (text) => page.waitForFunction(
    (expected) => document.getElementById('bCeil').textContent.trim() === expected, text, {timeout: 3000});
  try {
    await allowUp();
    await postFake({screen_owner: {owner: 'ui', standalone: 'SETTING_OFF'}});
    await waitBadge('天井: 使わない（設定が切）');
    await postFake({screen_owner: {owner: 'button', standalone: 'NO_SOURCE'}});
    await waitBadge('天井: 使わない（通信なし）');
    // 使っているとき（USE）は今までの天井の表示のまま
    await postFake({screen_owner: {owner: 'ui', standalone: 'USE'}});
    await waitBadge('天井 2600 mm');
    // 持ち主が上部モジュールのときは、切・通信なしでも出さない
    //（設定を切にすると偽物の昇降部は SETTING_OFF を出す。持ち主だけ module にする）
    await putStandalone(false);
    await postFake({screen_owner: null, other_owner: {name: 'ss', busy_label: '画像認識で操作中'}});
    await page.waitForTimeout(500);
    assert.ok(!(await badge()).includes('使わない'), `持ち主が module なのに理由が出た: ${await badge()}`);
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    stopKeeping();
    await postFake({screen_owner: null, other_owner: null});
    await putStandalone(true).catch(() => {});
    await cleanup();
  }
});

// 15: 設定画面の「天井の閾値」を保存すると PUT が昇降部（偽物）へ中継され、昇降部の判定が新しい値になる
//     （WP-CAM-12。画面が送らない・中継しない・判定が固定の 500 のままの変異を、画面から通して縛る）
test('15 設定画面の天井の閾値を保存すると昇降部へ中継され、判定に効く', async (browser) => {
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
    await page.waitForSelector('#settings.show');
    const input = page.locator('#stBody tr[data-key="ceiling_margin_mm"] input');
    assert.equal(await input.inputValue(), '500', '欄に昇降部の値が出る');
    // 範囲外は保存できない
    await input.fill('149');
    assert.equal(await page.locator('#stSave').isDisabled(), true, '149 は保存できない');
    await input.fill('3001');
    assert.equal(await page.locator('#stSave').isDisabled(), true, '3001 は保存できない');
    // 3000 mm にすると、天井まで 2600 mm でも「近い」で上昇しない
    await input.fill('3000');
    assert.equal(await page.locator('#stSave').isDisabled(), false);
    await page.click('#stSave');
    await page.waitForSelector('#settings:not(.show)', {state: 'attached', timeout: 3000});
    assert.equal(await margin(), 3000, '昇降部の値が変わった（中継された）');
    await pressUp(page);
    await watcher.waitFor((s) => s.reason === 'CEILING_NEAR', 2000, '設定の値で天井が近いと判定');
    await page.mouse.up();
    // 500 に戻すと、同じ 2600 mm で上昇できる
    await restore();
    assert.equal(await margin(), 500);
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

/* --- 16. 省電力の重ね表示（WP-UI-05） ----------------------------------------- */
test('16 省電力中は重ね表示を出し、押すと touch を送る（静止画のボタンも）', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  try {
    const result = await page.evaluate(() => {
      // `state.power` は WP-CAM-13 が入れる。ここでは届いた state を saving に差し替えて見る
      last_state = Object.assign({}, last_state, {power: {mode: 'saving'}});
      render();
      const power = document.getElementById('bPower');
      const visible = getComputedStyle(power).display !== 'none';
      const text = power.textContent;
      const sent = [];
      const original = send;
      send = (message) => { sent.push(message); original(message); };
      power.click();
      document.getElementById('snapBtn').click();
      send = original;
      // 古いアプリ（state.power が無い）では何も出さない
      last_state = Object.assign({}, last_state, {power: null});
      render();
      const hidden = getComputedStyle(power).display === 'none';
      return {visible, text, sent, hidden};
    });
    assert.equal(result.visible, true, '省電力中の重ね表示が出ていない');
    assert.equal(result.text, '省電力中です。操作すると戻ります。機体の無線が無くなると電源を切ります');
    assert.deepEqual(result.sent, [{t: 'touch'}, {t: 'touch'}], '重ね表示と静止画のボタンが touch を送っていない');
    assert.equal(result.hidden, true, 'state.power が無いのに重ね表示が出ている');
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    await cleanup();
  }
});

/* --- 17. ヨーの原点・向き・ss が動かしている間の表示（WP-UI-06）・原点取りの表示（WP-UI-07） ------------------ */
test('17 「ヨーの原点を取り直す」で yaw_rehome を送り、探し直して原点を取る・向きは原点の前は「—」・busy_label を出す・原点取りの表示を出す', async (browser) => {
  // 前の試験（7 の io_lost）のあと、偽の UNO は天井の値を入れ直すまで行を返さず IO_LOST が残り、原点探しが PAUSED のままになる（18 と同じ）。先に直す
  await postFake({io_lost: false});
  const stopCeiling = keepCeiling();
  const {page, errors, cleanup} = await openScreen(browser);
  try {
    // 実物のサーバーまで通す: 押すと原点を捨てて探し直し、向きが分からなくなって（SEARCHING）、また原点が取れる
    const sent = await page.evaluate(() => {
      const out = [];
      const original = send;
      send = (message) => { out.push(message); original(message); };
      document.getElementById('yawRehome').click();
      send = original;
      return out;
    });
    assert.deepEqual(sent, [{t: 'yaw_rehome'}], 'ボタンが yaw_rehome を送っていない');
    await page.waitForFunction(() => last_state && last_state.yaw_home === 'SEARCHING' && last_state.yaw_zeroed === false, null, {timeout: 5000});
    // 偽物は原点の位置から探し直すとほぼ 1 周回るので（yaw_home_dps 10 で最大 36 秒）、完了まで長めに待つ
    await page.waitForFunction(() => last_state.yaw_home === 'DONE' && last_state.yaw_zeroed === true && last_state.yaw_deg !== null, null, {timeout: 60000});
    const result = await page.evaluate(() => {
      const button = document.getElementById('yawRehome');
      const yawHome = document.getElementById('osdYawHome');
      const lines = [];
      const show = (yawHomeState, yawLine, yawLineRaw) => {
        last_state = Object.assign({}, last_state, {yaw_home: yawHomeState, yaw_line: yawLine, yaw_line_raw: yawLineRaw});
        render();
        lines.push({shown: getComputedStyle(yawHome).display !== 'none', text: yawHome.textContent});
      };
      show('SEARCHING', true, 742);
      show('PAUSED', true, 742);
      show('FAILED', false, 123);
      show('NO_SENSOR', null, null);
      show('DONE', true, 742);
      // 原点の前（yaw_deg が null）は「—」。0° と出さない
      last_state = Object.assign({}, last_state, {yaw_deg: null, yaw_zeroed: false, busy_label: null});
      render();
      const before = document.getElementById('osdY').textContent;
      const busyHidden = getComputedStyle(document.getElementById('osdBusy')).display === 'none';
      // 原点を合わせたあと
      last_state = Object.assign({}, last_state, {yaw_deg: -12.3, yaw_zeroed: true, busy_label: '画像認識で操作中'});
      render();
      const busy = document.getElementById('osdBusy');
      return {label: button.textContent, lines, before, busyHidden,
        after: document.getElementById('osdY').textContent,
        busyShown: getComputedStyle(busy).display !== 'none', busyText: busy.textContent};
    });
    assert.equal(result.label, 'ヨーの原点を取り直す');
    assert.equal(result.lines[0].shown, true, 'SEARCHING で原点取りの表示が出ていない');
    assert.ok(result.lines[0].text.includes('原点を探しています'), `SEARCHING の文言が違う: ${result.lines[0].text}`);
    assert.ok(result.lines[0].text.includes('742'), `白線の生の値が出ていない: ${result.lines[0].text}`);
    assert.equal(result.lines[1].shown, true);
    assert.ok(result.lines[1].text.includes('原点を探しています'), `PAUSED の文言が SEARCHING と違う: ${result.lines[1].text}`);
    assert.equal(result.lines[2].shown, true);
    assert.ok(result.lines[2].text.includes('原点が見つからない（取り直しで探し直す）'), `FAILED の文言が SEARCHING と同じ: ${result.lines[2].text}`);
    assert.ok(result.lines[2].text.includes('123'), `白線の生の値が出ていない: ${result.lines[2].text}`);
    assert.equal(result.lines[3].shown, true);
    assert.ok(result.lines[3].text.includes('原点のセンサが読めない'), `NO_SENSOR の文言が違う: ${result.lines[3].text}`);
    assert.equal(result.lines[4].shown, true, '取れたあとでも白線の表示が出ていない');
    assert.ok(result.lines[4].text.includes('742'), `白線の生の値が出ていない: ${result.lines[4].text}`);
    assert.ok(!result.lines[4].text.includes('原点を探しています'), '取れたあとに探している表示が出ている');
    assert.equal(result.before, 'ヨー —', '原点の前に向きを出している（0° と出してはいけない）');
    assert.equal(result.busyHidden, true, 'ss が動かしていないのに busy_label が出ている');
    assert.equal(result.after, 'ヨー -12.3°');
    assert.equal(result.busyShown, true, 'ss が動かしている間に busy_label が出ていない');
    assert.equal(result.busyText, '画像認識で操作中');
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    stopCeiling();
    await cleanup();
  }
});

test('18 ARM_LINK は案内だけで確認のボタンも arm_confirm も無く、原点の前の腕の警告は link: true のときだけ出る', async (browser) => {
  const {page, errors, cleanup} = await openScreen(browser);
  const KNOWN_BUTTONS = new Set(['openSettings', 'snapBtn', 'toggleGuide', 'zIn', 'zLvl', 'zOut', 'bPower',
    'snapClose', 'snapZIn', 'snapZLvl', 'snapZOut', 'yawRehome', 'stCancel', 'stSave',
    'gotoTargetBtn', 'gotoBottomBtn', 'gotoStop', 'ylSave']);
  try {
    // 前の試験（7 の io_lost）のあと、偽の UNO は天井の値を入れ直すまで行を返さず IO_LOST が残る。
    // IO_LOST は ARM_LINK より上に出るので、先に値を入れ直して行を戻す（順番に依らないように）
    await postFake({ceiling: {status: 'MEASURED', mm: 2600}});
    // 腕が出ていて通信が切れた（#4e）。高さは読めない（原点の前）
    await postFake({arm: {attached: true, link: false, confirm: 4, out: null}, height_ok: false});
    await page.waitForFunction(() => last_state && last_state.lift.reason === 'ARM_LINK', null, {timeout: 3000});
    const bar = await page.evaluate(() => {
      const el = document.getElementById('stopbar');
      return {text: el.textContent, shown: el.classList.contains('show'), note: document.getElementById('buttonNote').textContent};
    });
    assert.equal(bar.shown, true);
    assert.equal(bar.text, '測定機構と通信できません。昇降部の画面で確認してください');
    // link: false のあいだは、原点の前の警告も腕の警告も出さない（通信できていないので腕の位置は分からない）
    assert.ok(!bar.note.includes('下げる前に腕を格納'), `link: false なのに原点の前の警告: ${bar.note}`);
    // 確認のボタンは無く、どのボタンを押しても arm_confirm を送らない
    const result = await page.evaluate((known) => {
      const sent = [];
      const original = send;
      send = (message) => { sent.push(message); original(message); };
      const buttons = Array.from(document.querySelectorAll('button, [role=button], input[type=button], input[type=submit]'));
      const unknown = buttons.filter((b) => b.id && !known.includes(b.id) && !b.dataset.axis).map((b) => b.id || b.textContent);
      const unnamed = buttons.filter((b) => !b.id && !b.dataset.axis).map((b) => b.textContent);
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

    // 通信が切れていて out が true と残っていても（link: false）、原点の前の警告は出さない
    await postFake({arm: {attached: true, link: false, confirm: null, out: true}, height_ok: false});
    await page.waitForFunction(() => last_state && last_state.arm && last_state.arm.link === false && last_state.arm.confirm === null, null, {timeout: 3000});
    const stale = await page.evaluate(() => document.getElementById('buttonNote').textContent);
    assert.ok(!stale.includes('下げる前に腕を格納'), `link: false なのに原点の前の警告: ${stale}`);
    // 通信できていて腕が出ている・原点の前: 警告を出す（止めない）
    await postFake({arm: {attached: true, link: true, confirm: null, out: true}, height_ok: false});
    await page.waitForFunction(() => last_state && last_state.arm && last_state.arm.link === true, null, {timeout: 3000});
    const warn = await page.evaluate(() => document.getElementById('buttonNote').textContent);
    assert.ok(warn.includes('腕が出ています。下げる前に腕を格納してください'), `警告が出ていない: ${warn}`);
    // 高さが読めれば普通の「腕が出ています」だけ
    await postFake({height_ok: true});
    await page.waitForFunction(() => last_state.lift.height_ok === true, null, {timeout: 3000});
    const plain = await page.evaluate(() => document.getElementById('buttonNote').textContent);
    assert.equal(plain, '腕が出ています');
    assert.deepEqual(errors, [], '画面に JavaScript のエラー');
  } finally {
    await postFake({arm: null, height_ok: true}).catch(() => {});
    await cleanup();
  }
});

/* --- 19. 目標の高さへで着いて送るのをやめる ---------------------------------- */
test('19 「目標の高さへ」で昇降部が目標に着いて送るのをやめる', async (browser) => {
  await allowUp(1200);
  const stopCeiling = keepCeiling();
  const {page, cleanup} = await openScreen(browser);
  const watcher = observe();
  await watcher.opened;
  try {
    await page.fill('#gotoTarget', '1230');
    await page.click('#gotoTargetBtn');
    const arrived = await watcher.waitFor(
      (s) => s.lift_goto && s.lift_goto.status === 'ARRIVED', 15000, '目標に着く');
    assert.equal(arrived.lift_goto.status, 'ARRIVED');
    await page.waitForFunction(
      () => document.getElementById('stopbar').textContent.includes('着きました')
        || document.getElementById('stopbar').classList.contains('show'), null, {timeout: 3000});
    const stopVisible = await page.evaluate(() => getComputedStyle(document.getElementById('gotoStop')).display !== 'none');
    assert.equal(stopVisible, false, '着いたら停止ボタンが消える（送るのをやめた）');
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
    await page.click('#gotoBottomBtn');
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
  await postFake({ceiling: {status: 'MEASURED', mm: 2600}, height_mm: 1200, bottom: false});
  const stopCeiling = keepCeiling();
  const {page, cleanup} = await openScreen(browser);
  const watcher = observe();
  await watcher.opened;
  try {
    await page.fill('#gotoTarget', '1600');
    await page.click('#gotoTargetBtn');
    await watcher.waitFor((s) => s.lift_goto && s.lift_goto.status === 'MOVING', 5000, 'goto 開始');
    // 別の画面が上昇の hold を押す
    const other = observe();
    await other.opened;
    await other.close(); // watcher を経由して観察するだけではなく、直接メッセージも送る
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

/* --- 22. 設定画面の「ヨーの原点取りのセンサ」（WP-UI-08。spec §2.4） ------------ */
test('22 ヨーの原点取りのセンサ: 保存で PUT が通り GET で同じ値が返り、今の値は state で変わる', async (browser) => {
  const yawLine = async () => (await (await fetch(`${BASE}/api/yaw_line`)).json());
  const before = await yawLine();
  // 元に戻せるよう、今の値を覚えておく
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
    await page.waitForSelector('#settings.show');
    // 今の値・白かは state（`yaw_line_raw`・`yaw_line`）から常に更新する
    await page.waitForFunction(() => last_state && typeof last_state.yaw_line_raw === 'number' && document.getElementById('ylNow').textContent === String(last_state.yaw_line_raw), null, {timeout: 3000});
    const live = await page.evaluate(() => ({now: document.getElementById('ylNow').textContent, white: document.getElementById('ylWhite').textContent}));
    assert.equal(live.now, String(await page.evaluate(() => last_state.yaw_line_raw)), '今の値が state の値と一致する');
    assert.equal(live.white, await page.evaluate(() => (last_state.yaw_line ? '白' : '黒')), '白かどうかが state と一致する');
    // 開いたとき GET で入れる（既定 600/400）
    await page.waitForFunction(() => document.getElementById('ylOn').value === '600', null, {timeout: 3000});
    assert.equal(await page.locator('#ylOff').inputValue(), '400');
    // 同じ値では保存できない（保存ボタンが無効で理由が出る）
    assert.equal(await page.locator('#ylSave').isDisabled(), true, '同じ値は保存できない');
    assert.match(await page.locator('#ylErr').innerText(), /今の保存値と同じ/, '理由が出ている');
    // 範囲外（0〜1023 の整数以外）も保存できない
    await page.fill('#ylOn', '1024');
    assert.equal(await page.locator('#ylSave').isDisabled(), true, '1024 は保存できない');
    assert.match(await page.locator('#ylErr').innerText(), /0〜1023/, '範囲の理由が出ている');
    // 同じ値同士（on == off）も保存できない
    await page.fill('#ylOn', '500');
    await page.fill('#ylOff', '500');
    assert.equal(await page.locator('#ylSave').isDisabled(), true, '同じ値同士は保存できない');
    // 変えて保存すると PUT /api/yaw_line が通り、GET で同じ値が返る
    await page.fill('#ylOn', '700');
    await page.fill('#ylOff', '300');
    assert.equal(await page.locator('#ylSave').isDisabled(), false);
    await page.click('#ylSave');
    // サーバーの値が変わるまで待つ
    await page.waitForFunction(async () => {
      const body = await (await fetch('/api/yaw_line')).json();
      return body.on_raw === 700 && body.off_raw === 300;
    }, null, {timeout: 3000});
    assert.ok(puts.length >= 1, `PUT /api/yaw_line を送っている（${puts.length}）`);
    // 保存したあとは「保存値と同じ」なので再び無効になる
    assert.equal(await page.locator('#ylSave').isDisabled(), true, '保存したあとは同じ値なので無効');
    const after = await yawLine();
    assert.equal(after.on_raw, 700, 'GET で保存した on_raw が返る');
    assert.equal(after.off_raw, 300, 'GET で保存した off_raw が返る');
  } finally {
    await cleanup();
    // 保存してしまった値を元に戻す（次の試験に影響させない）
    await fetch(`${BASE}/api/yaw_line`, {
      method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({on_raw: before.on_raw, off_raw: before.off_raw}),
    });
  }
});

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox'],
  });
  let failed = 0;
  // ONLY=16,17 のように番号で絞れる（Windows などで全部を通すと時間がかかるとき）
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
