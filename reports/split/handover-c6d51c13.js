import {i as readPending,c as readReceiptKey,e as element,a as action,j as clearTerminal}from'./storefront-fa463c81.js';// 公用终端交接：先让上一位买手抄走自己的恢复凭据，再清空本机全部采购痕迹。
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
}export{mount};