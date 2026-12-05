// 使い方: node check_noscroll.js <index.html のパス or http://...>
//   playwright が require できないときは PLAYWRIGHT_PATH=<.../node_modules/playwright> を付ける。
//   ブラウザは CHROME_PATH があればそれ、無ければ playwright 同梱の Chromium。
// 2026-12-05 版（Spec-ui.md §0.1）: 画面は決まった大きさ（横長 1280×720・縦長 960×1280）で描いて拡大するので、
//   端末の大きさは見ない。横長・縦長 × 3 つの画面（カメラ・昇降部・設定〈区分ごと〉）× いくつかの状態で、
//   ・#app の中のスクロール・中身のはみ出し
//   ・押す部品がカード（.card・.main・.secbody・.lcol・.rcol）の外へはみ出す
//   ・押す部品が 56 論理 px より小さい（映像の道具・十字の中央の表示を除く）
//   を検出する。モックアップ専用の操作帯（#mockbar）は対象外。
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const target = process.argv[2];
const url = /^https?:/.test(target) ? target : 'file://' + require('path').resolve(target);
const orients = ['land', 'port'];
const screens = ['cam', 'lift'];
const states = ['normal', 'goto', 'link', 'ws', 'ceilNear', 'power', 'arm', 'meas', 'yawFail'];
(async () => {
  const opt = process.env.CHROME_PATH ? {executablePath: process.env.CHROME_PATH} : {};
  const b = await chromium.launch(opt);
  const p = await b.newPage({viewport: {width: 1400, height: 1400}});
  let fail = 0, n = 0;
  const check = async (label) => {
    n++;
    await p.waitForTimeout(120);
    const bad = await p.evaluate(() => {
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
  await p.goto(url);
  for (const o of orients) {
    await p.click(`#mOrient [data-v=${o === 'land' ? 'land' : 'port'}]`);
    for (const sc of screens) {
      await p.click(`#mScreen [data-v=${sc}]`);
      for (const st of states) {
        await p.click(`#mState [data-v=${st}]`);
        await p.click(`#mScreen [data-v=${sc}]`);   // 測定機構の確認は昇降部の画面へ移るので戻す
        await check(`${o} ${sc} ${st}`);
      }
      await p.click('#mState [data-v=normal]');
      // 設定の区分ごと
      await p.click(`#${sc === 'cam' ? 'scCam' : 'scLift'} [data-go=set]`);
      for (const sec of await p.$$eval('#secList button', bs => bs.filter(x => x.offsetParent !== null).map(x => x.dataset.sec))) {
        await p.click(`#secList [data-sec=${sec}]`);
        await check(`${o} ${sc} settings ${sec}`);
      }
      await p.click('#setBack');
    }
  }
  console.log(`${n - fail}/${n} 通過`);
  await b.close();
  process.exit(fail ? 1 : 0);
})();
