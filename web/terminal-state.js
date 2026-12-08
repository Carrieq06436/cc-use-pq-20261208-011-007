// 公用终端的本机状态约定。采购面板与交接面板都通过这里访问 sessionStorage，
// 保证交接时能一次性清走采购单、找回回显和结果未返回的未决凭据。
export const cartStorageKey = 'harvest-cart-v1';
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

export function readReceiptKey() {
  const store = backend();
  if (!store) return '';
  try {
    const value = store.getItem(receiptStorageKey);
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

export function rememberReceipt(requestId) {
  if (!isValidId(requestId)) return;
  try {
    backend()?.setItem(receiptStorageKey, requestId);
  } catch {
    // 存储受限时凭据仍显示在页面上，由买手自行抄录。
  }
}

export function readPending() {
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

export function rememberPending(requestId) {
  if (!isValidId(requestId)) return;
  try {
    backend()?.setItem(pendingStorageKey, JSON.stringify({requestId, at: Date.now()}));
  } catch {
    // 与凭据回显同样的降级策略。
  }
}

export function forgetPending() {
  try {
    backend()?.removeItem(pendingStorageKey);
  } catch {
    // 没有存储时本来就没有未决标记。
  }
}

export function clearTerminal() {
  const store = backend();
  if (!store) return;
  for (const key of storageKeys) {
    try {
      store.removeItem(key);
    } catch {
      // 逐项尽力清理，避免一项受限影响其余凭据清除。
    }
  }
}
