'use strict';
// 接着用他留着的那一页（docs/EDGE.md“一个人的页留着”）。前两条不启动浏览器：照固定脚本交操作的办法直接发 /rbi/act；第三条是真浏览器。
//   ① 他停了停，又改了已经交出去的输入框里的字：接着用那一页、只重设这个值，不重新打开从头做一遍。
//      从头做一遍是错的：他点过“查询”再改框里的字，从头做会拿新的字替他再查一遍；源站上他看到的是查出来的那一页
//   ② 留着的那一页到期了，只好重新打开、整串从头做一遍：每一步等它带出来的数据请求回来再做下一步——头一下点开的东西还没画出来，第二下就落空
//   ③ 上一次还没回来他又输了字：换完接着交出去（以前要等他再动一下才交）
const test = require('node:test');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer').default;
const { startStack, findChrome, until, sleep } = require('../support/stack');

const body = (html) => { const s = String(html || ''), i = s.indexOf('<body'); if (i < 0) return s; const a = s.indexOf('>', i), z = s.lastIndexOf('</body>'); return s.slice(a + 1, z > a ? z : undefined); }; // 整份文档取 body 里面；本来就是 body 里面的就原样
// body 里面每个 id="…" 的元素：它的编号、结构位置（和固定脚本的 pathOf 同一算法：从 body 往下数子元素，跳过 script 那些）
function where(html) {
  const out = {}, stack = [{ n: 0, path: '' }], VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/, SKIP = /^(?:script|noscript|template|meta)$/;
  const re = /<(\/?)([a-zA-Z0-9]+)((?:"[^"]*"|'[^']*'|[^>])*?)>/g;
  let m;
  while ((m = re.exec(body(html)))) {
    const top = stack[stack.length - 1], tag = m[2].toLowerCase();
    if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
    if (SKIP.test(tag)) continue;
    const path = top.path + (top.path ? '/' : '') + top.n++;
    const own = /\sid="([^"]*)"/.exec(m[0]), num = /\sdata-xy-id="(\d+)"/.exec(m[0]);
    if (own && num) out[own[1]] = { id: Number(num[1]), path };
    if (!VOID.test(tag)) stack.push({ n: 0, path });
  }
  return out;
}
const input = (w, value) => ({ kind: 'input', id: w.id, path: w.path, value });
const click = (w) => ({ kind: 'click', id: w.id, path: w.path });
// 表里的行（表头不算）：第一格的字、是不是藏着的
const rowsOf = (html) => { const b = body(html), i = b.indexOf('<tbody'); return [...(i < 0 ? '' : b.slice(i)).matchAll(/<tr[^>]*>[\s\S]*?<\/tr>/g)].map((m) => [(/>([A-Z][a-z]+)<\/td>/.exec(m[0]) || [, '?'])[1], /\shidden(?=[\s=>])/.test(m[0])]); };
const boxOf = (html, placeholder) => { const m = new RegExp('<input[^>]*placeholder="' + placeholder + '"[^>]*>').exec(body(html)); return m ? (/\svalue="([^"]*)"/.exec(m[0]) || [, ''])[1] : null; };

async function acting(t, opts, prepare) {
  const stack = await startStack(opts || {});
  t.after(() => stack.stop());
  if (prepare) prepare(stack); // 页面上的东西要在源站那一边先摆好，他打开的那一页才有
  const who = await stack.login('admin2');
  const first = await stack.req('GET', '/projects', { cookie: who.cookie });
  assert.equal(first.status, 200, 'he opens the list' + stack.tail());
  const act = async (actions) => {
    const r = await stack.req('POST', '/rbi/act', { cookie: who.cookie, body: { base: '/projects', actions } });
    assert.equal(r.status, 200, stack.tail());
    assert.equal(r.json && r.json.ok, true, String(r.json && r.json.msg));
    return r.json.html;
  };
  const counted = async () => (await stack.admin('GET', '/rbi/admin/state')).json.stats;
  return { stack, who, first, act, counted };
}

test('he changed a box he had already handed over: the page he kept is used again and only the new value is set — a search he made before is not made again with the new text', { timeout: 300000 }, async (t) => {
  const p = await acting(t, {}, (stack) => { stack.origin.st.form = true; });
  const w = where(p.first.text), sq = w.sq, sgo = w.sgo;
  assert.ok(sq && sgo, 'the form is on the page' + p.stack.tail());
  const searched = await p.act([input(sq, 'an'), click(sgo)]); // 提交了表单：按“an”筛，只看得见一行
  assert.deepEqual(rowsOf(searched), [['Bravo', true], ['Banner', false], ['Birch', true]]);
  assert.equal(boxOf(searched, 'Search by form'), 'an');
  const again = await p.act([input(sq, 'ir'), click(sgo)]); // 他又改了框里的字，没有再提交
  assert.deepEqual(rowsOf(again), [['Bravo', true], ['Banner', false], ['Birch', true]], 'the list is still the one he searched for: he did not search again with the new text');
  assert.equal(boxOf(again, 'Search by form'), 'ir', 'and the box shows what he typed since');
  const s = await p.counted();
  assert.equal(s.againIn, 2, 'both times the page he kept was used again');
  assert.equal(s.againFresh, 0, 'nothing was done again from the start');
});

test('the page he kept has expired, so the whole list is done again from the start: each step waits for what it asked for, so the second click lands on what the first one opened', { timeout: 300000 }, async (t) => {
  const p = await acting(t, { keepMs: 1200 }, (stack) => { stack.origin.st.chain = true; }); // 留着的那一页 1.2 秒就到期（整套环境里调短了）
  const st = p.stack.origin.st;
  const s1 = where(p.first.text).step1;
  assert.ok(s1, 'the first step is on the page' + p.stack.tail());
  const one = await p.act([click(s1)]);
  assert.match(one, /id="step2"/, 'the first step opened the second one' + p.stack.tail());
  const s2 = where(one).step2;
  const two = await p.act([click(s1), click(s2)]);
  assert.match(two, /data-done="1"/, 'both steps done: the page notes it');
  st.slow['/api/chain'] = 500; // 第一步问的那个接口慢一点
  await sleep(5600); // 留着的那一页到期了（1.2 秒），同一串操作的短缓存也过了（5 秒）：下一下只好重新打开，整串从头做一遍
  const whole = await p.act([click(s1), click(s2)]);
  st.slow = {};
  assert.match(whole, /data-done="1"/, 'done again from the start, the second click still lands on what the first one opened' + p.stack.tail());
  const s = await p.counted();
  assert.equal(s.againIn, 2, 'the first two were done on the page he kept');
  assert.equal(s.againFresh, 0, 'the last one was a new page, not the page he kept');
});

test('in a real browser: what he typed while the previous one was still on its way is applied as soon as that one is back, on the page he kept — the click is not made again from the start', { timeout: 600000 }, async (t) => {
  const stack = await startStack({});
  t.after(() => stack.stop());
  const st = stack.origin.st;
  const browser = await puppeteer.launch({ headless: true, executablePath: await findChrome(), args: ['--disable-gpu', '--disable-dev-shm-usage', '--no-sandbox'] });
  t.after(() => browser.close().catch(() => {}));
  const who = await stack.login('admin2');
  const ctx = await browser.createBrowserContext();
  t.after(() => ctx.close().catch(() => {}));
  const page = await ctx.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  await page.setCookie({ name: 'rbi_sid', value: /rbi_sid=([0-9a-f]+)/.exec(who.cookie)[1], domain: '127.0.0.1', path: '/' });
  const problems = [], asks = [];
  page.on('pageerror', (e) => problems.push('page error: ' + String(e && e.message || e).slice(0, 100)));
  page.on('request', (r) => { if (new URL(r.url()).pathname === '/rbi/act') { try { asks.push((JSON.parse(r.postData() || '{}').actions || []).map((a) => a.kind + (a.value !== undefined ? '=' + a.value : '')).join('+')); } catch (e) { asks.push('?'); } } });
  const view = () => page.evaluate(() => {
    const trs = [...document.querySelectorAll('tbody tr')], dbg = window.__rbiDebug ? window.__rbiDebug() : null;
    return { rows: trs.length, shown: trs.filter((tr) => !tr.hidden).length, q: (document.querySelector('#q') || {}).value || '', busy: !!(dbg && dbg.busy) };
  });
  const idle = (pred, ms) => until(async () => { const v = await view().catch(() => null); return v && !v.busy && pred(v) ? v : null; }, ms || 90000, 100);
  await page.goto(stack.url + '/projects', { waitUntil: 'load', timeout: 60000 });
  const first = await idle((v) => v.rows === 3);
  assert.ok(first, 'he opens the list' + stack.tail());

  await page.click('#q');
  await page.type('#q', 'an');
  const typed = await idle((v) => v.q === 'an' && v.shown === 1);
  assert.ok(typed, 'filtered as he types' + stack.tail());

  // “再取两行”还在路上（接口按住了），他又把框里的字改了
  st.slow['/api/projects?offset=3&limit=2'] = 2500;
  asks.length = 0;
  await page.click('#more');
  await page.click('#q');
  await page.keyboard.press('End');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.type('#q', 'x');
  const v = await idle((x) => x.rows === 4 && x.q === 'x' && x.shown === 0, 60000);
  st.slow = {};
  assert.ok(v, 'the new text filters the list too, without him touching anything again' + JSON.stringify(await view().catch((e) => String(e))) + stack.tail());
  assert.deepEqual(asks, ['input=an+click', 'input=x+click'], 'the fixed script hands over the whole list again with the changed value (as it always did)');
  const s = (await stack.admin('GET', '/rbi/admin/state')).json.stats;
  assert.equal(s.againFresh, 0, 'the page he kept was not opened again to do the whole list from the start');
  assert.equal(s.againIn, 3, 'each of the three was done on the page he kept'); // 输字、“再取两行”、改了的字
  assert.deepEqual(problems, [], 'nothing went wrong in his browser');
});
