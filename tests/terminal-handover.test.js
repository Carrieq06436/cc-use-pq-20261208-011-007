import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from '../ops/build.js';
import {startMarket} from '../market/http.js';
import {createCart} from '../web/cart.js';
import * as state from '../web/terminal-state.js';

function fakeSessionStorage() {
  const map = new Map();
  globalThis.sessionStorage = {
    getItem:key => (map.has(key) ? map.get(key) : null),
    setItem:(key,value) => {map.set(String(key),String(value));},
    removeItem:key => {map.delete(key);},
    clear:() => map.clear(),
    _dump:() => [...map.keys()],
  };
  return globalThis.sessionStorage;
}

test('交接状态机：凭据回显、未决标记与一次性清空互相独立',() => {
  const storage = fakeSessionStorage();
  // 初始为空。
  assert.equal(state.readReceiptKey(),'');
  assert.equal(state.readPending(),null);

  state.rememberReceipt('req-216005bb-c8d2-4a6f-ba23-1a5ec0b2de83');
  state.rememberPending('req-216005bb-c8d2-4a6f-ba23-1a5ec0b2de83');
  assert.equal(state.readReceiptKey(),'req-216005bb-c8d2-4a6f-ba23-1a5ec0b2de83');
  assert.deepEqual(state.readPending().requestId,'req-216005bb-c8d2-4a6f-ba23-1a5ec0b2de83');
  assert.ok(state.readPending().at <= Date.now());

  // 已受理确认返回后撤掉未决标记，但保留买手找回用的回显。
  state.forgetPending();
  assert.equal(state.readPending(),null);
  assert.equal(state.readReceiptKey(),'req-216005bb-c8d2-4a6f-ba23-1a5ec0b2de83');

  // 交接清空采购单、回显和未决标记的全部键。
  state.rememberPending('req-other-1234');
  state.clearTerminal();
  assert.deepEqual(storage._dump(),[]);
  assert.equal(state.readReceiptKey(),'');
  assert.equal(state.readPending(),null);
  delete globalThis.sessionStorage;
});

test('损坏或非法的未决标记不会让交接流程崩溃',() => {
  const storage = fakeSessionStorage();
  storage.setItem('harvest-pending-v1','{broken');
  assert.equal(state.readPending(),null);
  storage.setItem('harvest-pending-v1',JSON.stringify({requestId:'非法编号',at:1}));
  assert.equal(state.readPending(),null);
  // 非法编号不写入。
  state.rememberPending('bad id');
  assert.equal(storage.getItem('harvest-pending-v1'),JSON.stringify({requestId:'非法编号',at:1}));
  state.rememberReceipt('x');
  assert.equal(state.readReceiptKey(),'');
  state.clearTerminal();
  assert.deepEqual(storage._dump(),[]);
  delete globalThis.sessionStorage;
});

test('sessionStorage 整体不可用时状态函数静默降级，不抛出',() => {
  // 不定义 globalThis.sessionStorage，terminal-state 的 backend() 必须返回 null。
  assert.equal(Object.prototype.hasOwnProperty.call(globalThis,'sessionStorage'),false);
  assert.doesNotThrow(() => {
    state.rememberReceipt('req-dead-storage');
    state.rememberPending('req-dead-storage');
    state.forgetPending();
    state.clearTerminal();
  });
  assert.equal(state.readReceiptKey(),'');
  assert.equal(state.readPending(),null);
});

test('采购单 clear 清空内容、通知订阅者并同步移除存储键',() => {
  const storage = fakeSessionStorage();
  const cart = createCart(storage);
  const counts = [];
  cart.subscribe(count => counts.push(count));
  assert.ok(cart.add({sku:'corn',name:'玉米',unit:'盒',min:2}));
  assert.ok(cart.add({sku:'oat',name:'莜麦面',unit:'袋',min:2}));
  assert.equal(cart.count(),2);
  assert.notEqual(storage.getItem('harvest-cart-v1'),null);
  cart.clear();
  assert.equal(cart.count(),0);
  assert.deepEqual(cart.selection(),[]);
  assert.equal(storage.getItem('harvest-cart-v1'),null);
  assert.deepEqual(counts,[1,2,0]);
  // 空采购单再清空是幂等的，不重复通知。
  cart.clear();
  assert.deepEqual(counts,[1,2,0]);
  delete globalThis.sessionStorage;
});

test('交接后服务端语义：已受理确认照常完成，原请求重试不重复扣库存',async t => {
  const root = await mkdtemp(join(tmpdir(),'harvest-handover-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const manifest = await build(root);
  const server = await startMarket(root,{});
  t.after(() => server.close());

  const pickup = {destination:'expo',day:1,lines:[{sku:'potato',quantity:3}]};
  const quote = await (await fetch(server.url+'/api/quote',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(pickup),
  })).json();
  assert.equal(quote.ready,true);
  const command = {requestId:'req-handover-delay',pickup,proof:quote.proof};

  // 模拟终端在收到响应前交接：请求已经到达服务端并完成落账。
  const first = await fetch(server.url+'/api/orders',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(command),
  });
  assert.equal(first.status,201);
  const receipt = await first.json();
  assert.equal(receipt.number,'order-1');
  assert.equal(receipt.requestId,'req-handover-delay');

  // 上一位买手在独立会话凭确认编号找回，并下载供货清单。
  const lookup = await fetch(server.url+'/api/order/req-handover-delay');
  assert.equal(lookup.status,200);
  assert.deepEqual((await lookup.json()).lines,receipt.lines);
  const packing = await fetch(server.url+'/api/packing/req-handover-delay');
  assert.equal(packing.status,200);
  assert.match(await packing.text(),/potato-new/);

  // 同一确认请求原样重试：返回同一单据（repeated），库存只扣一次。
  const retry = await fetch(server.url+'/api/orders',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(command),
  });
  assert.equal(retry.status,200);
  const again = await retry.json();
  assert.equal(again.repeated,true);
  assert.equal(again.number,'order-1');
  assert.equal(server.ledger.state().orders,1);
  assert.deepEqual(server.ledger.inspect('potato').lots,[{
    id:'potato-new',expiry:15,quantity:22,ready:0,
  }]);

  // 不知道确认编号就无法通过找回或下载入口读到明细。
  assert.equal((await fetch(server.url+'/api/order/req-somebody-else')).status,404);
  assert.equal((await fetch(server.url+'/api/packing/req-somebody-else')).status,404);

  // 下一位买手的新确认独立编号、独立单据。
  const nextPickup = {destination:'expo',day:1,lines:[{sku:'oat',quantity:2}]};
  const nextQuote = await (await fetch(server.url+'/api/quote',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(nextPickup),
  })).json();
  const next = await (await fetch(server.url+'/api/orders',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({requestId:'req-next-buyer',pickup:nextPickup,proof:nextQuote.proof}),
  })).json();
  assert.equal(next.number,'order-2');
  assert.equal(server.ledger.state().orders,2);
  assert.ok(manifest.assets[manifest.entry].dynamic.some(name => name.startsWith('handover-')),
    '交接功能必须是独立按需块');
  assert.ok(!manifest.initial.some(name => name.startsWith('handover-')),
    '交接块不得进入首屏闭包');
});
