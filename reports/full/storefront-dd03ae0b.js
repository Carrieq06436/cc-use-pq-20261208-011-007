function money(minor) {
  return '¥' + (minor / 100).toFixed(2);
}

function businessDay(day) {
  return new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai', month:'long', day:'numeric',
  }).format(new Date(Date.UTC(2026, 10, 15 + day)));
}function element(tag,text='',attrs={}) {
  const item = document.createElement(tag);
  item.textContent = text;
  for (const [name,value] of Object.entries(attrs)) item.setAttribute(name,value);
  return item;
}

function action(text,handler,attrs={}) {
  const button = element('button',text,{type:'button',...attrs});
  button.addEventListener('click',handler);
  return button;
}

function labelled(label,input) {
  const wrap = element('label',label);
  wrap.append(input);
  return wrap;
}

async function request(path, {data,signal} = {}) {
  const response = await fetch(path,{
    signal,
    ...(data ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)} : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.message),result,{status:response.status});
  return result;
}

function table(headings,rows) {
  const output = element('table');
  const head = element('thead');
  const fields = element('tr');
  for (const title of headings) fields.append(element('th',title,{scope:'col'}));
  head.append(fields);
  const body = element('tbody');
  for (const row of rows) {
    const record = element('tr');
    for (const value of row) record.append(value instanceof HTMLElement ? value : element('td',String(value)));
    body.append(record);
  }
  output.append(head,body);
  return output;
}

function totals(goods,freight,total) {
  const detail = element('dl','',{class:'totals'});
  for (const [title,value] of [['商品小计',goods],['发运费用',freight],['合计',total]]) {
    detail.append(element('dt',title),element('dd',money(value)));
  }
  return detail;
}// 公用终端的本机状态约定。采购面板与交接面板都通过这里访问 sessionStorage，
// 保证交接时能一次性清走采购单、找回回显和结果未返回的未决凭据。
const cartStorageKey = 'harvest-cart-v1';
const receiptStorageKey = 'harvest-receipt-v1';
const pendingStorageKey = 'harvest-pending-v1';
const storageKeys = Object.freeze([cartStorageKey, receiptStorageKey, pendingStorageKey]);

function backend() {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}

// 确认编号形如 req-<uuid>，恢复框也可能粘贴服务端 identity 规则内的编号，
// 这里只做本机防呆，权威校验仍由服务端 /api/order 与 /api/orders 完成。
function isValidId(value) {
  return typeof value === 'string' && value.length >= 2 && value.length <= 48 &&
    /^[a-z][a-z0-9-]*[a-z0-9]$/.test(value);
}

function readReceiptKey() {
  const store = backend();
  if (!store) return '';
  try {
    const value = store.getItem(receiptStorageKey);
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

function rememberReceipt(requestId) {
  if (!isValidId(requestId)) return;
  try {
    backend()?.setItem(receiptStorageKey, requestId);
  } catch {
    // 存储受限时凭据仍显示在页面上，由买手自行抄录。
  }
}

function readPending() {
  const store = backend();
  if (!store) return null;
  try {
    const raw = store.getItem(pendingStorageKey);
    if (!raw) return null;
    const marker = JSON.parse(raw);
    if (!marker || !isValidId(marker.requestId)) return null;
    return {requestId: marker.requestId, at: Number.isFinite(marker.at) ? marker.at : null};
  } catch {
    return null;
  }
}

function rememberPending(requestId) {
  if (!isValidId(requestId)) return;
  try {
    backend()?.setItem(pendingStorageKey, JSON.stringify({requestId, at: Date.now()}));
  } catch {
    // 与凭据回显同样的降级策略。
  }
}

function forgetPending() {
  try {
    backend()?.removeItem(pendingStorageKey);
  } catch {
    // 没有存储时本来就没有未决标记。
  }
}

function clearTerminal() {
  const store = backend();
  if (!store) return;
  for (const key of storageKeys) {
    try {
      store.removeItem(key);
    } catch {
      // 逐项尽力清理，避免一项受限影响其余凭据清除。
    }
  }
}function restore(storage) {
  try {
    const list = JSON.parse(storage.getItem(cartStorageKey));
    if (!Array.isArray(list)) return [];
    return list.filter(row => row && typeof row.name === 'string' && typeof row.unit === 'string' &&
      typeof row.sku === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(row.sku) &&
      Number.isInteger(row.quantity) && row.quantity >= 1 && row.quantity <= 300).slice(0,12);
  } catch {
    return [];
  }
}

function createCart(storage) {
  let rows = new Map(restore(storage).map(row => [row.sku,row]));
  const listeners = new Set();
  function write(next) {
    rows = next;
    const result = [...next.values()];
    try {
      storage.setItem(cartStorageKey,JSON.stringify(result));
    } catch {
      // The open tab can still edit the cart when storage is unavailable.
    }
    for (const listener of listeners) listener(result.length);
  }
  return {
    selection() {
      return structuredClone([...rows.values()]);
    },
    count() {
      return rows.size;
    },
    quantity(sku) {
      return rows.get(sku)?.quantity ?? 0;
    },
    add(item) {
      if (rows.size === 12 && !rows.has(item.sku)) return false;
      const {sku,name,unit,min} = item;
      const quantity = Math.min(300,rows.has(sku) ? rows.get(sku).quantity+1 : min);
      write(new Map(rows).set(sku,{sku,name,unit,quantity}));
      return true;
    },
    set(sku,quantity) {
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > 300 || !rows.has(sku)) return false;
      const next = new Map(rows);
      if (quantity === 0) next.delete(sku);
      else next.set(sku,{...next.get(sku),quantity});
      write(next);
      return true;
    },
    clear() {
      if (rows.size === 0) return;
      rows = new Map();
      try {
        storage.removeItem(cartStorageKey);
      } catch {
        // 存储受限时内存中的采购单仍已清空。
      }
      for (const listener of listeners) listener(0);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}function sessionStore() {
  try {
    return sessionStorage;
  } catch {
    return {getItem:() => null,setItem:() => {}};
  }
}

const cart = createCart(sessionStore());
const list = document.querySelector('#products');
const status = document.querySelector('#status');
const panel = document.querySelector('#panel');
const cartCount = document.querySelector('#count');
const cartOpen = document.querySelector('#cart-open');
const handoverOpen = document.querySelector('#handover-open');
const form = document.querySelector('#search-form');
let controller;
let panelVersion = 0;
let release = () => {};

function handleAdd(product) {
  const accepted = cart.add(product);
  status.textContent = accepted ? product.name+'已加入采购单' : '采购单最多选择十二种展品';
}

function render(records) {
  const cards = document.createDocumentFragment();
  for (const product of records) {
    const currency = money(product.price) + ' / ' + product.unit;
    const card = element('article','',{'data-sku':product.sku});
    const grade = element('p',product.band==='chilled' ? '冷藏' : '常温',{class:'band'});
    const detail = action('查看批次',event => openPanel('detail',event.currentTarget,product),{'data-detail':product.sku});
    const add = action('加入采购单',() => handleAdd(product),{'data-add':product.sku});
    add.setAttribute('aria-label','加入采购单：'+product.name);
    const controls = element('div','',{class:'row'});
    controls.append(detail,add);
    card.append(grade,element('h2',product.name),element('p',currency,{class:'price'}),controls);
    cards.append(card);
  }
  list.replaceChildren(cards);
  list.dataset.total = records.length;
  status.textContent = records.length ? '找到 '+records.length+' 件展品' : '未找到符合条件的展品';
}

async function browse() {
  controller?.abort();
  const current = controller = new AbortController();
  const args = new URLSearchParams({
    q:document.querySelector('#keyword').value,
    group:document.querySelector('#group').value,
  });
  status.textContent = '正在查询展品';
  try {
    const found = await request('/api/catalog?'+args,{signal:current.signal});
    if (controller !== current) return;
    render(found.records);
    if (document.body.dataset.ready !== 'true') {
      document.body.dataset.ready = 'true';
      performance.mark('list-ready');
    }
  } catch (error) {
    if (error.name === 'AbortError') return;
    status.textContent = error.message;
    if (!document.body.dataset.ready) document.body.dataset.ready = 'error';
  }
}

function closePanel(origin) {
  panelVersion++;
  release();
  release = () => {};
  panel.hidden = true;
  panel.replaceChildren();
  delete panel.dataset.view;
  if (origin?.isConnected) origin.focus();
  else if (origin) cartOpen.focus();
}

async function openPanel(view,origin,product) {
  closePanel();
  const version = panelVersion;
  const close = action('关闭',() => closePanel(origin),{id:'close-panel'});
  const content = element('div');
  content.replaceChildren(element('p','正在加载',{role:'status'}));
  panel.replaceChildren(close,content);
  panel.hidden = false;
  panel.dataset.view = 'loading';
  close.focus();
  performance.mark(view+'-start');
  try {
    const feature = view === 'detail' ? await Promise.resolve().then(function(){return batches}) : await Promise.resolve().then(function(){return purchase});
    if (version !== panelVersion) return;
    release = feature.mount(content,cart,product,() => handleAdd(product));
    panel.dataset.view = view;
    performance.mark(view+'-ready');
  } catch (error) {
    if (version === panelVersion) {
      content.replaceChildren(element('p',error.message,{role:'alert'}));
      panel.dataset.view = 'error';
    }
  }
}

async function openHandover(origin) {
  // 不调用 closePanel：采购面板里可能还有“结果未返回”的确认在等待响应。
  // 先保留其控制器与未决标记，让交接面板展示凭据；只有真正清空或关闭时才释放。
  const previous = release;
  panelVersion++;
  const version = panelVersion;
  release = () => {};
  const close = action('关闭',() => closePanel(origin),{id:'close-panel'});
  const content = element('div');
  content.replaceChildren(element('p','正在加载',{role:'status'}));
  panel.replaceChildren(close,content);
  panel.hidden = false;
  panel.dataset.view = 'loading';
  close.focus();
  performance.mark('handover-start');
  try {
    // 交接功能独立成块，只在买手按下“终端交接”时才下载。
    const feature = await Promise.resolve().then(function(){return handover});
    if (version !== panelVersion) return;
    release = feature.mount(content,cart,() => {
      closePanel(origin);
      status.textContent = '终端已清空，欢迎下一位买手选购';
      void browse();
    },previous);
    panel.dataset.view = 'handover';
    performance.mark('handover-ready');
  } catch (error) {
    if (version === panelVersion) {
      content.replaceChildren(element('p',error.message,{role:'alert'}));
      panel.dataset.view = 'error';
    }
  }
}

form.addEventListener('submit',event => {
  event.preventDefault();
  void browse();
});
cartOpen.addEventListener('click',() => openPanel('purchase',cartOpen));
handoverOpen.addEventListener('click',() => openHandover(handoverOpen));
panel.addEventListener('keydown',event => {
  if (event.key === 'Escape') panel.querySelector('#close-panel')?.click();
});
cartCount.textContent = cart.count();
cart.subscribe(count => {cartCount.textContent = count;});
void browse();function mount$2(host,cart,product,add) {
  const controller = new AbortController();
  const heading = element('h2',product.name);
  const status = element('p','正在读取批次',{role:'status'});
  const detail = element('div','',{id:'batch-detail'});
  const button = action('加入采购单',add,{class:'primary'});
  const current = element('p','',{id:'batch-selection'});
  const update = () => {current.textContent = '采购单已选 '+cart.quantity(product.sku)+' '+product.unit;};
  const unsubscribe = cart.subscribe(update);
  update();
  host.replaceChildren(heading,status,detail,button,current);
  request('/api/product/'+product.sku,{signal:controller.signal}).then(result => {
    status.textContent = '';
    detail.append(element('p',result.description),
      element('p','起订 '+result.min+' '+result.unit+'，到货后至少保留 '+result.life+' 天售卖期。'),
      table(['批次','可发货','到期','账面余量'],result.lots.map(lot => [
        lot.id,businessDay(lot.ready),businessDay(lot.expiry),lot.quantity+' '+result.unit,
      ])));
    detail.dataset.ready = 'true';
    performance.mark('batch-data-ready');
  }).catch(error => {
    if (error.name !== 'AbortError') status.textContent = error.message;
  });
  return () => {
    unsubscribe();
    controller.abort();
  };
}var batches=/*#__PURE__*/Object.freeze({__proto__:null,mount:mount$2});const issues = {
  MINIMUM:'未到起订数量',DAY_UNAVAILABLE:'所选日无法到货',
  BAND_UNAVAILABLE:'线路无法承运该温层',UNAVAILABLE:'符合发运日及保质期的库存不足',
};

function shipment(item) {
  return [
    item.band === 'chilled' ? '冷藏' : '常温',businessDay(item.dispatch),
    businessDay(item.arrival),item.units,money(item.charge),
  ];
}

function displayQuote(quote) {
  const container = element('div','',{id:'quote-result','data-feasible':quote.ready});
  const rows = quote.lines.map(row => {
    let detail;
    if (row.issue) {
      const amount = row.available !== undefined ? ' · 可用 '+row.available+' '+row.unit : '';
      detail = issues[row.issue]+amount;
    } else {
      detail = row.lots.map(lot => lot.id+' × '+lot.quantity+'（'+businessDay(lot.expiry)+'到期）').join('，');
    }
    return [row.name,row.quantity+' '+row.unit,detail,row.issue ? '不可报' : money(row.value)];
  });
  container.append(element('h3',quote.ready ? '报价明细' : '部分商品暂无法承诺'),
    table(['展品','采购量','批次或原因','商品金额'],rows),
    table(['温层','发货','到货','数量','运费'],quote.consignments.map(shipment)),
    totals(quote.subtotal,quote.freight,quote.total));
  return container;
}

function displayReceipt(receipt) {
  const section = element('section','',{id:'receipt','data-number':receipt.number});
  section.append(element('h3','已确认 · '+receipt.number),
    element('p',receipt.destination+' · '+businessDay(receipt.day)),
    element('p','确认编号 '+receipt.requestId,{id:'receipt-key'}),
    table(['展品','数量','确认批次'],receipt.lines.map(row => [
      row.name,row.quantity+' '+row.unit,row.lots.map(lot => lot.id+' × '+lot.quantity).join('，'),
    ])),
    totals(receipt.subtotal,receipt.freight,receipt.total),
    element('a','下载供货确认清单',{
      href:'/api/packing/'+encodeURIComponent(receipt.requestId),id:'packing-download',download:'',
    }));
  return section;
}

function mount$1(host, cart) {
  const destination = element('select','',{id:'destination',required:''});
  const day = element('select','',{id:'delivery-day'});
  for (let i=0;i<=6;i++) day.append(element('option',businessDay(i),{value:i}));
  const selection = element('div','',{id:'cart-lines'});
  const status = element('p','正在准备配送选项',{id:'quote-status',role:'status'});
  const result = element('div');
  const place = action('确认承诺',confirm,{id:'confirm',class:'primary'});
  const quote = action('核算报价',refresh,{id:'quote',class:'primary'});
  const restore = element('input','',{id:'order-key',placeholder:'确认编号',maxlength:48});
  restore.value = readReceiptKey();
  const recover = action('找回单据',lookup,{id:'recover'});
  const controller = new AbortController();
  let dirty = 0;
  let loaded = false;
  let running = false;
  let active = null;
  let disposed = false;
  let recoveryId = 0;

  function controls() {
    if (disposed) return;
    place.disabled = running || !active;
    quote.disabled = running || !loaded || cart.count() === 0;
    destination.disabled = !loaded || running;
    day.disabled = running;
    for (const control of selection.querySelectorAll('input,button')) control.disabled = running;
  }

  function change() {
    dirty++;
    active = null;
    result.replaceChildren();
    if (loaded) status.textContent = '请按当前采购条件重新核算';
    controls();
  }

  function render() {
    const rows = cart.selection();
    const items = rows.map(row => {
      const quantity = element('input','',{type:'number',value:row.quantity,min:1,max:300,
        'aria-label':row.name+'采购量','data-quantity':row.sku});
      quantity.addEventListener('change',() => {
        if (!cart.set(row.sku,quantity.valueAsNumber)) quantity.value = row.quantity;
      });
      const count = element('td');
      count.append(quantity);
      const remove = element('td');
      remove.append(action('移除',() => cart.set(row.sku,0),{'aria-label':'移除'+row.name}));
      return [row.name,row.unit,count,remove];
    });
    selection.replaceChildren(items.length ? table(['展品','单位','采购量','操作'],items) :
      element('p','请先将展品加入采购单。'));
    controls();
  }

  function currentInput() {
    const lines = cart.selection().map(({sku,quantity}) => ({sku,quantity}));
    return {destination:destination.value,day:Number(day.value),lines};
  }

  async function refresh() {
    if (!loaded || running || !cart.count()) return;
    const token = ++dirty;
    active = null;
    running = true;
    controls();
    status.textContent = '正在核算';
    performance.mark('quote-submit');
    try {
      const version = await request('/api/quote',{data:currentInput(),signal:controller.signal});
      if (disposed || token !== dirty) return;
      result.replaceChildren(displayQuote(version));
      if (version.ready) {
        active = {requestId:'req-'+crypto.randomUUID(),pickup:version.pickup,proof:version.proof};
      }
      status.textContent = version.ready ? '可提交本次承诺' : '请调整采购量或配送条件';
      performance.mark('quote-result');
    } catch (error) {
      if (!disposed) status.textContent = error.message;
    } finally {
      running = false;
      controls();
    }
  }

  async function confirm() {
    if (!active || running) return;
    const pending = active;
    const token = ++dirty;
    running = true;
    controls();
    status.textContent = '正在确认库存承诺';
    performance.mark('confirm-submit');
    restore.value = pending.requestId;
    rememberReceipt(pending.requestId);
    // 响应尚未回来前，凭据处于“是否已成交不确定”状态，交接面板据此提示买手抄走。
    rememberPending(pending.requestId);
    try {
      const completed = await request('/api/orders',{data:pending,signal:controller.signal});
      if (disposed || token !== dirty) return;
      forgetPending();
      result.replaceChildren(displayReceipt(completed));
      active = null;
      status.textContent = completed.repeated ? '已找回原确认单据' : '已取得库存承诺';
      performance.mark('purchase-result');
    } catch (error) {
      // 交接或关单中断了响应：本机无法判断是否已成交，保留未决凭据交给交接流程，
      // 绝不在下一位买手的页面继续渲染或重新确认。
      if (error.name === 'AbortError') return;
      if (disposed || token !== dirty) return;
      // 没有拿到服务端状态（连接中断、响应被挂起等）时成交与否不确定，保留未决凭据。
      if (!Number.isInteger(error.status)) return;
      // 服务端明确给出错误（如 409/400），此凭据没有成交，未决标记可以撤销。
      forgetPending();
      status.textContent = error.message;
      if (error.code === 'QUOTE_CHANGED') {
        active = null;
        result.replaceChildren(displayQuote(error.detail));
        status.textContent = '报价已变化，请核算后再次确认';
      }
    } finally {
      running = false;
      controls();
    }
  }

  async function lookup() {
    if (!restore.value) {
      status.textContent = '请填写确认编号';
      return;
    }
    const token = ++recoveryId;
    const version = dirty;
    try {
      const receipt = await request('/api/order/'+encodeURIComponent(restore.value.trim()),
        {signal:controller.signal});
      if (disposed || token !== recoveryId || version !== dirty) return;
      result.replaceChildren(displayReceipt(receipt));
      active = null;
      status.textContent = '已找回原确认单据';
      controls();
    } catch (error) {
      if (!disposed && token === recoveryId && version === dirty) status.textContent = error.message;
    }
  }

  const unsubscribe = cart.subscribe(() => {change(); render();});
  destination.addEventListener('change',change);
  day.addEventListener('change',change);
  host.replaceChildren(element('h2','采购单'),selection,
    labelled('配送地',destination),labelled('到货日',day),quote,place,status,result,
    element('h3','查询已确认单据'),labelled('确认编号',restore),recover);
  render();
  request('/api/delivery',{signal:controller.signal}).then(({destinations}) => {
    for (const item of destinations) destination.append(element('option',item.label,{value:item.id}));
    loaded = true;
    if (status.textContent === '正在准备配送选项') {
      status.textContent = '请选择配送条件并核算';
    }
    controls();
  }).catch(error => {
    if (!disposed) status.textContent = error.message;
  });
  return () => {
    disposed = true;
    controller.abort();
    unsubscribe();
  };
}var purchase=/*#__PURE__*/Object.freeze({__proto__:null,mount:mount$1});// 公用终端交接：先让上一位买手抄走自己的恢复凭据，再清空本机全部采购痕迹。
// 该模块由 storefront 按需动态加载，普通目录浏览不会预先下载。
function mount(host, cart, finish, releasePrevious = () => {}) {
  let disposed = false;
  let wiped = false;
  const pending = readPending();
  const receiptKey = readReceiptKey();
  const credentials = [...new Set([
    ...(pending ? [pending.requestId] : []),
    ...(receiptKey ? [receiptKey] : []),
  ])];

  function credentialCard(requestId, uncertain) {
    const card = element('div','',{class:'handover-card','data-credential':requestId,
      'data-uncertain':uncertain ? 'true' : 'false'});
    const box = element('input','',{value:requestId,readonly:'','aria-label':'恢复凭据确认编号',
      class:'handover-key'});
    card.append(
      element('h3',uncertain ? '办理状态不确定的确认' : '本终端已领取的恢复凭据'),
      element('p',uncertain ?
        '该确认请求的响应尚未回到终端，无法在本机判断是否已成交。请带此确认编号离开，在独立的浏览器会话用“找回单据”查询，不要把它交给下一位继续确认。' :
        '请带此确认编号离开终端；可在独立的浏览器会话找回单据并下载供货清单。'),
      box,
    );
    return card;
  }

  function reviewScreen() {
    const screen = element('div','',{id:'handover-review'});
    screen.append(element('h2','终端交接'),
      element('p','交接会清空本机采购单、历史回显与下载入口，并中断尚未返回的确认响应。上一位已受理的确认仍在服务端照常完成。'));
    if (credentials.length) {
      for (const requestId of credentials) {
        screen.append(credentialCard(requestId, Boolean(pending && pending.requestId === requestId)));
      }
    } else {
      screen.append(element('p','本机暂未领取恢复凭据，也没有结果未返回的确认。',
        {'data-empty':'true'}));
    }
    const wipe = action('确认交接并清空终端',execute,{id:'handover-wipe',class:'primary'});
    screen.append(element('p','清空后下一位买手将看不到任何上一位的采购明细。',{class:'handover-note'}),wipe);
    return screen;
  }

  function doneScreen(timing) {
    const screen = element('div','',{id:'handover-done','data-wiped':'true'});
    screen.append(
      element('h2','终端已交接'),
      element('p','本机采购单、找回回显与下载入口均已清除，未返回的响应不会再显示在本终端。'),
      element('p','交接生效时间 '+new Date(timing).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}),
        {id:'handover-time','data-time':String(timing)}),
    );
    if (credentials.length) {
      const list = element('ul','',{id:'handover-taken'});
      for (const requestId of credentials) list.append(element('li',requestId));
      screen.append(element('p','以下凭据仅展示一次，请确认上一位买手已自行抄录，终端不再保留：'),list);
    }
    screen.append(action('开始下一位买手',() => {
      if (!disposed) finish();
    },{id:'handover-next',class:'primary'}));
    return screen;
  }

  function execute() {
    if (disposed || wiped) return;
    performance.mark('handover-wipe-start');
    // 先中断采购面板仍在等待的响应，让迟到的确认永远不会渲染到下一位的页面。
    releasePrevious();
    cart.clear();
    clearTerminal();
    wiped = true;
    const timing = Date.now();
    performance.mark('handover-wipe-ready');
    host.replaceChildren(doneScreen(timing));
  }

  host.replaceChildren(reviewScreen());
  performance.mark('handover-ready');
  return () => {
    disposed = true;
    // 未执行清空就关闭交接面板时，也要交还并释放原采购视图的资源。
    if (!wiped) releasePrevious();
  };
}var handover=/*#__PURE__*/Object.freeze({__proto__:null,mount:mount});