// Explicit, local-development-only wallet for visible browser demonstrations.
// The normal index.html and production build never import this module.
export async function installDemoWallet() {
  if (
    !import.meta.env.DEV ||
    !['127.0.0.1', 'localhost'].includes(location.hostname)
  )
    throw new Error('演示钱包仅可在本机开发服务器使用。');
  const rpc = 'http://127.0.0.1:8545';
  let sequence = 0;
  async function send(method: string, params: unknown[] = []) {
    const response = await fetch(rpc, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method, params }),
    });
    const result = await response.json();
    if (result.error)
      throw Object.assign(new Error(result.error.message), result.error);
    return result.result;
  }
  if ((await send('eth_chainId')) !== '0x7a69')
    throw new Error('演示钱包只连接 chainId 31337。');
  const accounts: string[] = await send('eth_accounts');
  if (accounts.length < 3)
    throw new Error('本地节点未提供足够的公开测试账户。');
  const defaultIndex =
    location.port === '5173' ? 2 : location.port === '5174' ? 1 : 0;
  let selected = accounts[defaultIndex];
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const banner = document.createElement('aside');
  banner.className = 'demo-banner';
  banner.style.cssText =
    'background:#fff5d6;border-bottom:1px solid #ead79c;color:#59420b;font:13px/1.5 "Segoe UI","Microsoft YaHei",sans-serif';
  banner.innerHTML =
    '<div style="max-width:1240px;margin:0 auto;padding:8px 24px;display:flex;align-items:center;justify-content:space-between;gap:10px 20px;flex-wrap:wrap">' +
    '<div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">' +
    '<strong>本地演示钱包（非 MetaMask）</strong>' +
    '<label style="display:inline-flex;flex-direction:row;align-items:center;gap:8px;font-weight:600;margin:0">演示身份 <select aria-label="演示身份" style="padding:4px 10px;border-radius:6px;font-size:13px"></select></label>' +
    '</div>' +
    '<code class="demo-account" style="font-size:12px;background:#fffbf0;border:1px solid #ead79c;padding:2px 8px;border-radius:6px;word-break:break-all"></code>' +
    '</div>';
  const select = banner.querySelector('select')!;
  ['管理员', '商家', '用户'].forEach((label, index) => {
    const option = document.createElement('option');
    option.value = accounts[index];
    option.textContent = label;
    select.append(option);
  });
  select.value = selected;
  const accountLabel = banner.querySelector('.demo-account')!;
  accountLabel.textContent = selected;
  select.onchange = () => {
    selected = select.value;
    accountLabel.textContent = selected;
    listeners.get('accountsChanged')?.forEach((fn) => fn([selected]));
  };
  document.body.prepend(banner);
  async function confirm(method: string) {
    select.disabled = true;
    try {
      await new Promise<void>((resolve, reject) => {
        const dialog = document.createElement('dialog');
        dialog.style.cssText =
          'max-width:520px;border:1px solid #d0d8d1;border-radius:12px;padding:28px;font:16px/1.7 sans-serif';
        const title = document.createElement('h2');
        title.textContent =
          method === 'eth_sendTransaction'
            ? '确认本地测试交易'
            : '确认签署使用授权';
        const detail = document.createElement('p');
        detail.textContent = `测试账户：${selected}。仅使用本地测试链，不涉及真实资金。`;
        const accept = document.createElement('button');
        accept.textContent = '确认本次测试操作';
        const rejectButton = document.createElement('button');
        rejectButton.textContent = '拒绝本次操作';
        rejectButton.style.marginLeft = '12px';
        const close = (ok: boolean) => {
          dialog.close();
          dialog.remove();
          ok
            ? resolve()
            : reject(Object.assign(new Error('User rejected'), { code: 4001 }));
        };
        accept.onclick = () => close(true);
        rejectButton.onclick = () => close(false);
        dialog.oncancel = (event) => {
          event.preventDefault();
          close(false);
        };
        dialog.append(title, detail, accept, rejectButton);
        document.body.append(dialog);
        dialog.showModal();
      });
    } finally {
      select.disabled = false;
    }
  }
  Object.defineProperty(window, 'ethereum', {
    configurable: true,
    value: {
      on(event: string, fn: (...args: unknown[]) => void) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)!.add(fn);
      },
      removeListener(event: string, fn: (...args: unknown[]) => void) {
        listeners.get(event)?.delete(fn);
      },
      async request({
        method,
        params = [],
      }: {
        method: string;
        params?: unknown[];
      }) {
        if (method === 'eth_accounts' || method === 'eth_requestAccounts')
          return [selected];
        if (method === 'wallet_switchEthereumChain') {
          if ((params[0] as { chainId: string }).chainId !== '0x7a69')
            throw new Error('仅支持本地链。');
          return null;
        }
        const reads = new Set([
          'eth_chainId',
          'eth_blockNumber',
          'eth_getCode',
          'eth_call',
          'eth_getBlockByNumber',
          'eth_getBlockByHash',
          'eth_getBalance',
          'eth_estimateGas',
          'eth_gasPrice',
          'eth_maxPriorityFeePerGas',
          'eth_feeHistory',
          'eth_getTransactionByHash',
          'eth_getTransactionReceipt',
          'eth_getTransactionCount',
          'eth_getLogs',
          'eth_newFilter',
          'eth_getFilterChanges',
          'eth_uninstallFilter',
        ]);
        if (
          method === 'eth_sendTransaction' ||
          method === 'eth_signTypedData_v4'
        ) {
          const actor =
            method === 'eth_sendTransaction'
              ? (params[0] as { from: string }).from
              : params[0];
          if (String(actor).toLowerCase() !== selected.toLowerCase())
            throw new Error('演示身份已改变。');
          if ((await send('eth_chainId')) !== '0x7a69')
            throw new Error('不是本地测试链。');
          await confirm(method);
          if (
            method === 'eth_signTypedData_v4' &&
            typeof params[1] === 'string'
          )
            params[1] = JSON.parse(params[1]);
          return send(method, params);
        }
        if (!reads.has(method)) throw new Error(`演示钱包不支持 ${method}`);
        return send(method, params);
      },
    },
  });
}
