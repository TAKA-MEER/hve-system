// 使い方: node firmware/lift/web/tests/check_noscroll_lift.js <http://...>
//   例: node firmware/lift/web/tests/check_noscroll_lift.js http://127.0.0.1:18111/
//   playwright が require できないときは PLAYWRIGHT_PATH=<.../node_modules/playwright> を付ける。
//   ブラウザは既定で /usr/bin/google-chrome（CHROME_PATH で変更）。
//
// spec の mockup/check_noscroll.js と同じ考え（DetailedDesign-ui-th.md §6）。
// 画面は決まった大きさ（横長 1280×720・縦長 960×1280）で描いて拡大するので、端末の大きさは見ない。
// 横長・縦長 × 操作の画面・測定機構の確認・設定（区分ごと）× いくつかの状態で、
//   ・#app の中のスクロール・中身のはみ出し
//   ・押す部品がカード（.card・.main・.secbody・.lcol・.rcol）の外へはみ出す
//   ・押す部品が 56 論理 px より小さい
//   を検出する。状態は偽の昇降部（POST /api/fake）で作る。
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const target = process.argv[2] || 'http://127.0.0.1:18111/';
const base = target.replace(/\/$/, '');

const ORIENTS = [
  {name: 'land', viewport: {width: 1280, height: 720}},
  {name: 'port', viewport: {width: 960, height: 1280}},
];
const ARM_STOPPED = {attached: true, link: false, confirm: 12, out: null};
const STATES = [
  {name: 'normal', fake: {height_mm: 1200, bottom: false, height_ok: true, ceiling: {status: 'MEASURED', mm: 2200}, arm: null}},
  {name: 'bottom', fake: {height_mm: 0, bottom: true, height_ok: true, ceiling: {status: 'MEASURED', mm: 2200}, arm: null}},
  {name: 'meas', fake: {height_mm: 1200, bottom: false, height_ok: true, ceiling: {status: 'MEASURED', mm: 2200}, arm: {out: true}}},
  {name: 'arm', fake: {height_mm: 1200, bottom: false, height_ok: true, ceiling: {status: 'MEASURED', mm: 2200}, arm: ARM_STOPPED}, dialog: true},
  {name: 'home', fake: {height_mm: 0, height_ok: false, bottom: false, ceiling: {status: 'MEASURED', mm: 2200}, arm: {attached: true, link: true, confirm: null, out: true}}},
];

async function setFake(fake) {
  const response = await fetch(`${base}/api/fake`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(fake),
  });
  if (!response.ok) throw new Error(`POST /api/fake が ${response.status}`);
}

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox']});
  let fail = 0;
  let n = 0;
  const check = async (page, label) => {
    n += 1;
    await page.waitForTimeout(120);
    const bad = await page.evaluate(() => {
      const out = [];
      const app = document.getElementById('app');
      const k = app.getBoundingClientRect().width / app.offsetWidth;
      for (const el of app.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        if (el.offsetParent === null && cs.position !== 'fixed') continue;
        if (['svg', 'g', 'polygon', 'rect', 'text', 'circle', 'line', 'INPUT', 'OUTPUT'].includes(el.tagName)) continue;
        if (/(auto|scroll)/.test(cs.overflowY + cs.overflowX) && el.scrollHeight > el.clientHeight + 1) out.push('scrollable ' + (el.id || el.className));
        if (cs.overflow !== 'visible' && el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1 && !el.closest('.osd')) out.push('overflow ' + (el.id || el.className) + ` ${el.scrollHeight}>${el.clientHeight}`);
      }
      // 測定機構の確認の窓はヘッダを覆わない（ヘッダの下だけ。§0.2）
      const win = app.querySelector('.win.show');
      if (win) { const wr = win.getBoundingClientRect(); const hdr = document.getElementById('hdr').getBoundingClientRect();
        if (wr.top < hdr.bottom - 1) out.push('win covers header'); }
      const boxes = [...app.querySelectorAll('.card, .main, .secbody, .lcol, .rcol, .seclist, #hdr')].filter(c => c.offsetParent !== null);
      for (const x of app.querySelectorAll('button, input')) {
        if (x.offsetParent === null || x.closest('.why')) continue;
        const q = x.getBoundingClientRect();
        const box = boxes.filter(c => c.contains(x)).pop();
        if (box) { const r = box.getBoundingClientRect(); if (q.bottom > r.bottom + 1 || q.right > r.right + 1 || q.top < r.top - 1 || q.left < r.left - 1) out.push('outside ' + (x.id || x.textContent.trim().slice(0, 12))); }
        const small = x.matches('input[type=range], input[type=checkbox], input[type=radio], .snapclose');
        if (!small && q.height / k < 55.5) out.push(`small ${x.id || x.textContent.trim().slice(0, 12)} ${Math.round(q.height / k)}`);
      }
      return out;
    });
    if (bad.length) { fail++; console.log('NG', label, bad.slice(0, 8).join(' | ')); }
  };

  for (const orient of ORIENTS) {
    for (const state of STATES) {
      await setFake(state.dialog ? {...state.fake, arm: null} : state.fake);
      const page = await browser.newPage({viewport: orient.viewport});
      await page.goto(base + '/');
      await page.waitForFunction(() => document.getElementById('stPos').textContent.trim() !== '—', null, {timeout: 5000});
      await check(page, `${orient.name} main ${state.name}`);
      // 設定の区分ごと。確認ダイアログが出ていると設定のボタンが押せないので、
      // 設定の区分は先に測り、確認はあとに上から測る
      await page.click('#openSettings');
      for (const sec of ['speed', 'ceil', 'height', 'conn']) {
        await page.click(`#secList [data-sec=${sec}]`);
        await check(page, `${orient.name} settings ${sec} ${state.name}`);
      }
      if (state.dialog) { await page.click('#setBack'); await setFake(state.fake); await page.waitForSelector('#armConfirm.show', {timeout: 5000}); await check(page, `${orient.name} main ${state.name} dialog`); }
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
