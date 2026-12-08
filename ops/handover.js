import {strict as assert} from 'node:assert';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {build} from './build.js';
import {openChromium} from './browser.js';
import {collectPage} from './trace.js';
import {startMarket} from '../market/http.js';

async function freshPage(browser,url,errors) {
  const context = await browser.newContext({
    viewport:{width:1280,height:900},serviceWorkers:'block',acceptDownloads:true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror',error => errors.push(error.message));
  await page.goto(url);
  await page.locator('body[data-ready="true"] [data-sku="corn"]').waitFor();
  return {context,page};
}

// 让买手把指定商品加入采购单、打开采购面板并核算出可提交报价，返回其确认编号。
async function prepareQuote(page,sku,quantity,destination='expo',day='1') {
  await page.locator('[data-add="'+sku+'"]').click();
  await page.locator('#cart-open').click();
  await page.locator('#quote:not([disabled])').waitFor();
  const input = page.locator('[data-quantity="'+sku+'"]');
  await input.fill(String(quantity));
  await input.press('Tab');
  await page.locator('#destination').selectOption(destination);
  await page.locator('#delivery-day').selectOption(day);
  await page.locator('#quote').click();
  await page.locator('#quote-result[data-feasible="true"]').waitFor();
  await page.locator('#confirm:not([disabled])').waitFor();
}

async function openHandoverPanel(page) {
  await page.locator('#close-panel').click().catch(() => {});
  await page.locator('#handover-open').click();
  await page.locator('#handover-review').waitFor();
}

async function performWipe(page) {
  const started = Date.now();
  await page.locator('#handover-wipe').click();
  await page.locator('#handover-done[data-wiped="true"]').waitFor();
  const stamp = Number(await page.locator('#handover-time').getAttribute('data-time'));
  assert.ok(stamp >= started);
  const wipeMarks = await page.evaluate(() => ({
    start:performance.getEntriesByName('handover-wipe-start')[0]?.startTime,
    ready:performance.getEntriesByName('handover-wipe-ready')[0]?.startTime,
  }));
  return {stamp, wipeMs:wipeMarks.ready-wipeMarks.start};
}

// 交接后断言：新买手在采购面板、历史回显和下载入口都看不到上一位的明细。
async function assertTerminalClean(page,buyerA) {
  const storage = await page.evaluate(() => ({
    cart:sessionStorage.getItem('harvest-cart-v1'),
    receipt:sessionStorage.getItem('harvest-receipt-v1'),
    pending:sessionStorage.getItem('harvest-pending-v1'),
  }));
  assert.equal(storage.cart,null,'采购单残留');
  assert.equal(storage.receipt,null,'确认编号回显残留');
  assert.equal(storage.pending,null,'未决凭据残留');
  assert.equal(await page.locator('#count').textContent(),'0');
  await page.locator('#handover-next').click();
  await page.locator('#panel').waitFor({state:'hidden'});
  await page.locator('#cart-open').click();
  await page.locator('#cart-lines').waitFor();
  assert.match(await page.locator('#cart-lines').textContent(),/请先将展品加入采购单/);
  assert.equal((await page.locator('#order-key').inputValue()),'','找回框仍有上一位编号');
  assert.equal(await page.locator('#receipt').count(),0,'回执仍可见');
  assert.equal(await page.locator('#packing-download').count(),0,'下载入口仍可见');
  const bodyText = await page.locator('#panel').textContent();
  for (const sku of buyerA.skus) assert.ok(!bodyText.includes(sku),'面板泄露上一位商品 '+sku);
  assert.ok(!bodyText.includes(buyerA.requestId),'面板泄露上一位确认编号');
  await page.locator('#close-panel').click();
}

async function assertIndependentRecovery(browser,url,buyerA,errors) {
  const {context,page} = await freshPage(browser,url,errors);
  try {
    await page.locator('#cart-open').click();
    await page.locator('#order-key').fill(buyerA.requestId);
    await page.locator('#recover').click();
    await page.locator('#receipt[data-number="'+buyerA.receiptNumber+'"]').waitFor();
    const receiptText = await page.locator('#receipt').textContent();
    for (const sku of buyerA.skus) assert.ok(receiptText.includes(sku),'独立会话找回缺少商品 '+sku);
    const attachment = page.waitForEvent('download');
    await page.locator('#packing-download').click();
    const file = await attachment;
    assert.equal(file.suggestedFilename(),buyerA.receiptNumber+'.csv');
    return {recovered:true,download:file.suggestedFilename()};
  } finally {
    await context.close();
  }
}

async function takeResources(page,manifest) {
  const collected = await page.evaluate(collectPage);
  const assets = collected.assets.filter(item => item.path.startsWith('/assets/'));
  const name = item => item.path.slice('/assets/'.length);
  for (const entry of assets) {
    assert.equal(manifest.assets[name(entry)]?.bytes,entry.decoded,'资源长度与清单不一致 '+entry.path);
  }
  const handoverStart = collected.marks['handover-start'] ?? Infinity;
  return {
    beforeHandover:assets.filter(item => item.start <= handoverStart).map(name),
    handoverChunk:assets.filter(item => item.start > handoverStart).map(name),
    all:assets.map(entry => ({name:name(entry),network:entry.network,start:entry.start})),
  };
}

async function immediateSequence(browser,server,manifest,errors) {
  const {context,page} = await freshPage(browser,server.url,errors);
  const result = {sequence:'已完成后交接',errors:[]};
  try {
    await prepareQuote(page,'corn',6);
    await page.locator('#confirm').click();
    await page.locator('#receipt[data-number="order-1"]').waitFor();
    const requestId = await page.locator('#order-key').inputValue();
    assert.match(requestId,/^req-[a-z0-9-]+$/);
    const beforeHandover = await page.evaluate(() => ({
      receipt:sessionStorage.getItem('harvest-receipt-v1'),
      pending:sessionStorage.getItem('harvest-pending-v1'),
    }));
    assert.equal(beforeHandover.receipt,requestId);
    assert.equal(beforeHandover.pending,null,'已完成的确认不应留下未决标记');

    await openHandoverPanel(page);
    const review = page.locator('#handover-review');
    assert.equal(await review.locator('[data-uncertain="true"]').count(),0);
    assert.equal(await review.locator('[data-credential]').count(),1);
    assert.equal(await review.locator('[data-credential] input').inputValue(),requestId);
    const timing = await performWipe(page);
    result.handover = timing;
    result.resources = await takeResources(page,manifest);

    await assertTerminalClean(page,{requestId,skus:['corn']});
    result.recovery = await assertIndependentRecovery(browser,server.url,
      {requestId,skus:['corn'],receiptNumber:'order-1'},errors);

    // 买手 B 自己独立成交一笔，与 A 的库存承诺互不影响。
    await prepareQuote(page,'millet',2);
    await page.locator('#confirm').click();
    await page.locator('#receipt[data-number="order-2"]').waitFor();

    // 用 A 的原确认请求原样重试，服务端必须返回同一单据且不再扣库存。
    const repeated = await retryOriginal(server,requestId);
    assert.equal(repeated.status,200);
    assert.equal(repeated.body.number,'order-1');
    assert.equal(repeated.body.repeated,true);

    const corn = server.ledger.inspect('corn').lots.map(lot => [lot.id,lot.quantity]);
    const millet = server.ledger.inspect('millet').lots.map(lot => [lot.id,lot.quantity]);
    assert.deepEqual(corn,[['corn-early',0],['corn-late',8]]);
    assert.deepEqual(millet,[['millet-new',3]]);
    assert.equal(server.ledger.state().orders,2);
    result.server = {confirmations:server.ledger.state().orders,corn,millet,
      repeated:{number:repeated.body.number,repeated:repeated.body.repeated}};
    result.observed = '已完成单据交接后新终端无残留；独立会话可找回下载；同请求重试只返回原承诺';
    return result;
  } finally {
    await context.close();
  }
}

// 服务端已收到确认但响应被网络延迟挂住，交接在响应返回前发生。
async function delayedSequence(browser,server,manifest,errors) {
  const {context,page} = await freshPage(browser,server.url,errors);
  const result = {sequence:'确认响应延迟时交接',errors:[]};
  let captured = null;
  const held = [];
  await context.route('**/api/orders',async route => {
    if (route.request().method() !== 'POST') return route.continue();
    captured = JSON.parse(route.request().postData());
    // 先把请求真正发到服务端（保证已受理确认照常落账），但把响应扣住不放，
    // 直到交接清空终端后才 fulfill，模拟“确认响应被网络延迟”。
    const upstream = await context.request.fetch(route.request());
    await new Promise(done => held.push(done));
    // 终端清空会中止浏览器里的 fetch，Playwright 可能已自动结束该路由，
    // 此时 fulfill 会失败，但服务端承诺已经落账，忽略即可。
    try {
      await route.fulfill({response:upstream});
    } catch (error) {
      if (!String(error.message).includes('already handled')) throw error;
    }
  });
  try {
    await prepareQuote(page,'potato',3);
    await page.locator('#confirm').click();
    await page.waitForFunction(() => {
      const marker = sessionStorage.getItem('harvest-pending-v1');
      return marker && JSON.parse(marker).requestId;
    });
    const requestId = (await page.evaluate(() => JSON.parse(sessionStorage.getItem('harvest-pending-v1')))).requestId;

    await openHandoverPanel(page);
    const review = page.locator('#handover-review');
    await review.locator('[data-uncertain="true"][data-credential="'+requestId+'"]').waitFor();
    assert.match(await review.textContent(),/独立的浏览器会话/);
    const timing = await performWipe(page);
    // 此刻才放行被延迟的确认响应：它到达时本机面板已销毁且请求已被中止。
    for (const done of held.splice(0)) done();
    await context.unroute('**/api/orders').catch(() => {});
    result.handover = timing;
    result.resources = await takeResources(page,manifest);

    await assertTerminalClean(page,{requestId,skus:['potato']});
    // 给被延迟响应一个落账窗口，随后服务端应当已经完成这笔已受理确认。
    await waitForOrder(server,requestId);
    result.recovery = await assertIndependentRecovery(browser,server.url,
      {requestId,skus:['potato'],receiptNumber:'order-1'},errors);

    // 买手 B 在同一终端开始自己的选品与成交，看不到 A 的任何痕迹。
    await prepareQuote(page,'oat',2);
    await page.locator('#confirm').click();
    await page.locator('#receipt[data-number="order-2"]').waitFor();
    const buyerBKey = await page.locator('#order-key').inputValue();
    assert.match(buyerBKey,/^req-[a-z0-9-]+$/);
    assert.notEqual(buyerBKey,requestId,'买手 B 的回显混入了 A 的确认编号');
    assert.equal(await page.locator('#receipt').getAttribute('data-number'),'order-2');
    assert.ok(!(await page.locator('#receipt').textContent()).includes('potato'),
      '买手 B 的回执混入了 A 的采购明细');

    const repeated = await retryOriginal(server,requestId);
    assert.equal(repeated.status,200);
    assert.equal(repeated.body.number,'order-1');
    assert.equal(repeated.body.repeated,true);

    const potato = server.ledger.inspect('potato').lots.map(lot => [lot.id,lot.quantity]);
    const oat = server.ledger.inspect('oat').lots.map(lot => [lot.id,lot.quantity]);
    assert.deepEqual(potato,[['potato-new',22]]);
    assert.deepEqual(oat,[['oat-early',3],['oat-late',30]]);
    assert.equal(server.ledger.state().orders,2);
    result.server = {confirmations:server.ledger.state().orders,potato,oat,
      repeated:{number:repeated.body.number,repeated:repeated.body.repeated}};
    result.capturedRequest = {requestId:captured.requestId,lines:captured.pickup.lines};
    result.observed = '延迟响应在交接后到达也不渲染给下一位；已受理确认照常落账，重试不重复扣库存';
    return result;
  } finally {
    await context.unroute('**/api/orders').catch(() => {});
    await context.close();
  }
}

async function retryOriginal(server,requestId) {
  const receipt = await (await fetch(server.url+'/api/order/'+requestId)).json();
  const labelToId = Object.fromEntries(
    (await (await fetch(server.url+'/api/delivery')).json()).destinations.map(item => [item.label,item.id]));
  const command = {requestId,pickup:{
    destination:labelToId[receipt.destination],
    day:receipt.day,
    lines:receipt.lines.map(({sku,quantity}) => ({sku,quantity})),
  },proof:receipt.proof};
  const response = await fetch(server.url+'/api/orders',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(command),
  });
  return {status:response.status,body:await response.json()};
}

async function waitForOrder(server,requestId) {
  const deadline = Date.now()+5000;
  for (;;) {
    const response = await fetch(server.url+'/api/order/'+requestId);
    if (response.status === 200) return response.json();
    if (Date.now() > deadline) throw new Error('已受理确认未在预期时间落账：'+requestId);
    await new Promise(done => setTimeout(done,100));
  }
}

export async function measureHandover(root) {
  await mkdir(root,{recursive:true});
  const directory = join(root,'split');
  const manifest = await build(directory,'split');
  const browser = await openChromium();
  const errors = [];
  const sequences = [];
  const firstServer = await startMarket(directory,{});
  const secondServer = await startMarket(directory,{});
  try {
    // 普通个人浏览的对照：只看目录与批次，绝不预先加载终端交接功能。
    const probe = await freshPage(browser,firstServer.url,errors);
    try {
      await probe.page.locator('[data-detail="corn"]').click();
      await probe.page.locator('#batch-detail[data-ready="true"]').waitFor();
      await probe.page.locator('#close-panel').click();
      const probeAssets = await probe.page.evaluate(collectPage);
      const loaded = probeAssets.assets.map(item => item.path);
      assert.ok(!loaded.some(path => path.includes('handover-')),'普通浏览预加载了交接块');
      assert.ok(!loaded.some(path => path.includes('purchase-')),'普通浏览预加载了采购块');
      sequences.push({sequence:'普通浏览对照',preloadedHandover:false,
        assets:loaded.filter(path => path.startsWith('/assets/')).map(path => path.slice(8))});
    } finally {
      await probe.context.close();
    }

    // 两个交接序列使用各自独立的账本，库存占用互不干扰。
    sequences.push(await immediateSequence(browser,firstServer,manifest,errors));
    sequences.push(await delayedSequence(browser,secondServer,manifest,errors));
    assert.deepEqual(errors,[],'浏览器出现页面错误');
    const report = join(root,'handover-report.json');
    const document = {manifest:{id:manifest.id,initial:manifest.initial,initialGzip:manifest.initialGzip},
      browser:browser.version(),sequences};
    await writeFile(report,JSON.stringify(document,null,2)+'\n');
    for (const item of sequences) {
      if (item.handover) {
        console.log(item.sequence+' · 交接生效时间 '+new Date(item.handover.stamp).toISOString()+
          ' · 清空耗时 '+item.handover.wipeMs.toFixed(1)+' ms · 服务端确认数 '+item.server.confirmations);
      } else {
        console.log(item.sequence+' · 预加载交接块 '+item.preloadedHandover);
      }
    }
    console.log('交接证据报告 '+report);
    return document;
  } finally {
    await firstServer.close();
    await secondServer.close();
    await browser.close();
  }
}
