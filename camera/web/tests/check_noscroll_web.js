// 使い方: node camera/web/tests/check_noscroll_web.js <http://...>
//   例: node camera/web/tests/check_noscroll_web.js http://127.0.0.1:18000/
//   playwright が require できないときは PLAYWRIGHT_PATH=<.../node_modules/playwright> を付ける。
//   ブラウザは既定で /usr/bin/google-chrome（CHROME_PATH で変更）。
//
// docs/plan/spec/mockup/check_noscroll.js と同じ考え（横長・縦長 × 状態 × 設定の区分。
// 決まった大きさの #app の中のはみ出し・カードの外・56 論理 px 未満の押す物を検出する）。
// 状態は POST /api/fake（偽物の昇降部）と、state の上書き（render の呼び直し）で作る。
// #app の論理 px は scale で変わるため、スクリーン px を scale で割って論理 px として比べる。
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const target = process.argv[2] || 'http://127.0.0.1:18000/';
const base = target.replace(/\/$/, '');

const ORIENTS = [
  {name: '横長 1280×720', viewport: {width: 1280, height: 720}},
  {name: '縦長 960×1280', viewport: {width: 960, height: 1280}},
];

// 状態（偽物 API で作るもの）と、state の上書き（偽物 API で作れない状態）
const STATES = [
  {name: '通常'},
  {name: '昇降部と切断', override: (s) => ({...s, lift: {...s.lift, link: 'lost'}})},
  {name: 'カメラモジュールと切断', override: (s) => ({...s, lift: {...s.lift}, stale: true})},
  {name: '天井が近い', fake: {ceiling: {status: 'MEASURED', mm: 400}, height_mm: 1200, bottom: false}},
  {name: '天井の距離が測れない', fake: {ceiling: {status: 'READ_ERROR'}, height_mm: 1200, bottom: false}},
  {name: 'Arduino 応答なし', fake: {io_lost: true}},
  {name: '目標へ移動中（札と縁）', fake: {ceiling: {status: 'MEASURED', mm: 2600}, height_mm: 1200, bottom: false}},
  {name: '省電力中', override: (s) => ({...s, power: {mode: 'saving'}})},
  {name: 'ヨーの原点が見つからない', fake: {io_lost: true}},
  {name: '腕が出ている', fake: {arm_out: true}},
  {name: '別の上部モジュール操作中', fake: {other_owner: {name: 'ss', busy_label: '画像認識で操作中'}}},
];
const SECS = ['speed', 'ceil', 'yaw', 'ctl', 'height', 'conn'];

async function setFake(fake) {
  const response = await fetch(`${base}/api/fake`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(fake),
  });
  if (!response.ok) throw new Error(`POST /api/fake が ${response.status}（偽物を作れない）`);
}

const MEASURE = () => {
  const bad = [];
  const app = document.getElementById('app');
  const k = app.getBoundingClientRect().width / app.offsetWidth;
  const de = document.documentElement;
  if (de.scrollHeight > innerHeight + 1 || de.scrollWidth > innerWidth + 1) {
    bad.push(`page ${de.scrollWidth}x${de.scrollHeight}`);
  }
  for (const el of app.querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    if (el.offsetParent === null && cs.position !== 'fixed') continue;
    if (['svg', 'g', 'polygon', 'rect', 'text', 'circle', 'line', 'INPUT', 'OUTPUT'].includes(el.tagName)) continue;
    if (/(auto|scroll)/.test(cs.overflowY + cs.overflowX) && el.scrollHeight > el.clientHeight + 1) bad.push('scrollable ' + (el.id || el.className));
    // overflow が visible の要素は「はみ出し」であり、切り取りではないので対象外（mockup と同じ。文字の高さの丸めで出る 2〜4 px を拾わない）
    if (cs.overflow !== 'visible' && el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1 && !el.closest('.osd')) bad.push('overflow ' + (el.id || el.className) + ` ${el.scrollHeight}>${el.clientHeight}`);
  }
  // 押す部品がカードの外へはみ出す・56 論理 px より小さい（映像の道具・十字の中央の表示を除く）
  const boxes = [...app.querySelectorAll('.card, .main, .secbody, .lcol, .rcol, .seclist, #hdr')].filter(c => c.offsetParent !== null);
  for (const x of app.querySelectorAll('button, input')) {
    if (x.offsetParent === null || x.closest('.why')) continue;
    const q = x.getBoundingClientRect();
    const box = boxes.filter(c => c.contains(x)).pop();
    if (box) {
      const r = box.getBoundingClientRect();
      if (q.bottom > r.bottom + 1 || q.right > r.right + 1 || q.top < r.top - 1 || q.left < r.left - 1) {
        bad.push('outside ' + (x.id || x.textContent.trim().slice(0, 12)));
      }
    }
    const small = x.matches('input[type=range], input[type=checkbox], input[type=radio], .snapclose');
    if (!small && q.height / k < 55.5) bad.push(`small ${x.id || x.textContent.trim().slice(0, 12)} ${Math.round(q.height / k)}`);
  }
  return bad;
};

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome'});
  let fail = 0;
  let n = 0;
  for (const orient of ORIENTS) {
    for (const state of STATES) {
      if (state.fake) await setFake(state.fake);
      const page = await browser.newPage({viewport: orient.viewport});
      await page.goto(base + '/');
      await page.waitForFunction(() => typeof last_state !== 'undefined' && last_state && typeof last_state.clients === 'number', null, {timeout: 5000});
      await page.waitForTimeout(120);
      if (state.override) {
        if (state.override === STATES[2].override) {
          // カメラモジュールと切断: state を届かないようにする（last_state_at_ms を古くする）
          await page.evaluate(() => { last_state_at_ms = 0; render(); });
        } else {
          await page.evaluate((fn) => {
            const next = eval(fn);
            last_state = next(last_state);
            render();
          }, state.override.toString());
        }
      } else if (state.name === '目標へ移動中（札と縁）') {
        // 目標の高さへを押して自分の移動にする
        await page.fill('#gotoTarget', '3400');
        await page.click('#gotoGo');
        await page.waitForTimeout(300);
      }
      const bad = await page.evaluate(MEASURE);
      n += 1;
      if (bad.length) {
        fail += 1;
        console.log(`NG ${orient.name} ${state.name}: ${[...new Set(bad)].join(', ')}`);
      }
      await page.close();
      if (state.fake) await setFake({io_lost: false, arm_out: null, other_owner: null}).catch(() => {});
    }
    // 設定の区分ごと
    for (const sec of SECS) {
      await setFake({ceiling: {status: 'MEASURED', mm: 2600}, height_mm: 1200, bottom: false});
      const page = await browser.newPage({viewport: orient.viewport});
      await page.goto(base + '/');
      await page.waitForFunction(() => typeof last_state !== 'undefined' && last_state && typeof last_state.clients === 'number', null, {timeout: 5000});
      await page.click('#openSettings');
      await page.waitForSelector('#scSet.show');
      await page.click(`#secList [data-sec="${sec}"]`);
      await page.waitForTimeout(120);
      const bad = await page.evaluate(MEASURE);
      n += 1;
      if (bad.length) {
        fail += 1;
        console.log(`NG ${orient.name} settings ${sec}: ${[...new Set(bad)].join(', ')}`);
      }
      await page.close();
    }
  }
  console.log(`${n - fail}/${n} OK`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((error) => {
  console.error('検査が例外で止まった', error);
  process.exit(1);
});
