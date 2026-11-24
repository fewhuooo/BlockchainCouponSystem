import { test, expect, type Page } from '@playwright/test';
import { JsonRpcProvider, Contract } from 'ethers';
import { readFileSync } from 'node:fs';
const rpc = 'http://127.0.0.1:8545';
const provider = new JsonRpcProvider(rpc, undefined, { cacheTimeout: -1 });
const deployment = JSON.parse(
  readFileSync(
    new URL(
      '../../packages/contracts/deployments/localhost.json',
      import.meta.url,
    ),
    'utf8',
  ),
);
const contract = new Contract(deployment.address, deployment.abi, provider);
// Test-only wallet facade. Transactions and typed-data signatures are produced by
// the local node's unlocked test accounts; no facade is included in the app build.
async function wallet(page: Page, account: string, connected = true) {
  await page.addInitScript(
    ({ account, rpc, connected }) => {
      const listeners = new Map<string, Function[]>();
      let selected = account;
      let enabled = connected;
      let chain = '0x7a69';
      let rejectNext = false;
      (window as any).testWallet = {
        select(value: string) {
          selected = value;
          enabled = true;
          listeners.get('accountsChanged')?.forEach((fn) => fn([value]));
        },
        network(value: string) {
          chain = value;
          listeners.get('chainChanged')?.forEach((fn) => fn(value));
        },
        reject() {
          rejectNext = true;
        },
      };
      (window as any).ethereum = {
        on(event: string, fn: Function) {
          listeners.set(event, [...(listeners.get(event) ?? []), fn]);
        },
        removeListener(event: string, fn: Function) {
          listeners.set(
            event,
            (listeners.get(event) ?? []).filter((x) => x !== fn),
          );
        },
        async request({
          method,
          params = [],
        }: {
          method: string;
          params: any[];
        }) {
          if (method === 'eth_accounts') return enabled ? [selected] : [];
          if (method === 'eth_chainId') return chain;
          if (method === 'eth_requestAccounts') {
            enabled = true;
            return [selected];
          }
          if (method === 'wallet_switchEthereumChain') {
            chain = params[0].chainId;
            listeners.get('chainChanged')?.forEach((fn) => fn(chain));
            return null;
          }
          if (
            rejectNext &&
            (method === 'eth_signTypedData_v4' ||
              method === 'eth_sendTransaction')
          ) {
            rejectNext = false;
            throw Object.assign(new Error('User rejected'), { code: 4001 });
          }
          if (
            method === 'eth_signTypedData_v4' &&
            typeof params[1] === 'string'
          )
            params[1] = JSON.parse(params[1]);
          const response = await fetch(rpc, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: Date.now(),
              method,
              params,
            }),
          });
          const result = await response.json();
          if (result.error)
            throw Object.assign(new Error(result.error.message), result.error);
          return result.result;
        },
      };
    },
    { account, rpc, connected },
  );
}
test('真实本地链：授权、发行、领取、拒签、图片核销、历史和停用', async ({
  browser,
}, info) => {
  const accounts = (await provider.send('eth_accounts', [])) as string[];
  const [admin, merchant, user] = accounts;
  const adminPage = await browser.newPage();
  const merchantPage = await browser.newPage();
  const userPage = await browser.newPage();
  const pageErrors: string[] = [];
  for (const page of [adminPage, merchantPage, userPage])
    page.on('pageerror', (e) => pageErrors.push(e.message));
  await wallet(adminPage, admin);
  await wallet(merchantPage, merchant);
  await wallet(userPage, user, false);
  await adminPage.goto('http://127.0.0.1:5175/');
  await expect(
    adminPage.getByText('已完整扫描至区块', { exact: false }),
  ).toBeVisible();
  await adminPage.getByLabel('商家钱包地址').fill(merchant);
  await adminPage
    .getByRole('button', { name: '查询状态', exact: true })
    .click();
  await adminPage
    .getByRole('button', { name: '授权 / 恢复', exact: true })
    .click();
  await expect(
    adminPage.getByText('授权状态已确认。', { exact: true }),
  ).toBeVisible();
  await merchantPage.goto('http://127.0.0.1:5174/#create');
  const name = `联调阅读券 ${Date.now()}`;
  await merchantPage.getByLabel('活动名称').fill(name);
  await merchantPage.getByLabel('面额（人民币元）').fill('12.34');
  await merchantPage.getByLabel('发行数量（张）').fill('3');
  const localTime = new Date(Date.now() + 8 * 3600_000 + 3600_000)
    .toISOString()
    .slice(0, 16);
  await merchantPage.getByLabel('统一截止时间（UTC+8）').fill(localTime);
  await merchantPage.getByRole('button', { name: '确认创建活动' }).click();
  await expect(
    merchantPage.getByText('活动创建成功，可在“我的活动”查看。'),
  ).toBeVisible();
  const campaignId = await contract.getCampaignCount();
  await expect(
    merchantPage.getByText(
      `活动创建成功，可在“我的活动”查看。活动 ID：#${campaignId}`,
    ),
  ).toBeVisible();
  await userPage.goto('http://127.0.0.1:5173/');
  const ticket = userPage.locator('article').filter({ hasText: name });
  await expect(ticket).toBeVisible();
  await expect(ticket.getByText('¥12.34')).toBeVisible();
  await userPage.screenshot({
    path: info.outputPath('user-desktop.png'),
    fullPage: true,
  });
  await userPage.getByRole('button', { name: '连接钱包', exact: true }).click();
  await ticket.getByRole('button', { name: '领取优惠券' }).click();
  await expect(
    userPage.getByText('领取成功，可在“我的优惠券”查看。优惠券 ID：#'),
  ).toBeVisible();
  await expect(
    ticket.getByRole('button', { name: '领取优惠券' }),
  ).toBeDisabled();
  await userPage.getByRole('link', { name: '我的优惠券', exact: true }).click();
  await userPage
    .locator('article')
    .filter({ hasText: name })
    .getByRole('button', { name: '出示使用码' })
    .click();
  await userPage.evaluate(() => (window as any).testWallet.reject());
  await userPage.waitForTimeout(1200);
  await expect(
    userPage.getByText('点击生成，请钱包签署本次使用授权。', { exact: true }),
  ).toBeVisible();
  await userPage.getByRole('button', { name: '签名生成二维码' }).click();
  await expect(
    userPage.getByText('已取消钱包操作，链上状态未因此改变。'),
  ).toBeVisible();
  await userPage.waitForTimeout(1200);
  await expect(
    userPage.getByText('已取消钱包操作，链上状态未因此改变。'),
  ).toBeVisible();
  await userPage.getByRole('button', { name: '签名生成二维码' }).click();
  const qr = userPage.getByAltText('本次使用授权二维码');
  await expect(qr).toBeVisible();
  const src = await qr.getAttribute('src');
  const downloadPromise = userPage.waitForEvent('download');
  await userPage
    .getByRole('link', { name: '保存二维码图片', exact: true })
    .click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^coupon-\d+\.png$/);
  expect(await download.failure()).toBeNull();
  await merchantPage.goto('http://127.0.0.1:5174/#redeem');
  await merchantPage.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException('Denied', 'NotAllowedError');
    };
  });
  await merchantPage.getByRole('button', { name: '开启摄像头' }).click();
  await expect(
    merchantPage.getByText('摄像头权限被拒绝，请允许访问或上传图片。'),
  ).toBeVisible();
  await merchantPage.locator('input[type=file]').setInputFiles({
    name: 'coupon.png',
    mimeType: 'image/png',
    buffer: Buffer.from(src!.split(',')[1], 'base64'),
  });
  await expect(
    merchantPage.getByRole('button', { name: '确认核销', exact: true }),
  ).toBeEnabled();
  const validPayload = await merchantPage.locator('textarea').inputValue();
  await merchantPage.getByText('粘贴二维码内容', { exact: true }).click();
  await merchantPage.locator('textarea').fill(
    JSON.stringify({
      ...JSON.parse(validPayload),
      deploymentId: `0x${'f'.repeat(64)}`,
    }),
  );
  await merchantPage
    .getByRole('button', { name: '验证内容', exact: true })
    .click();
  await expect(
    merchantPage.getByText('二维码不属于当前网络或部署实例。'),
  ).toBeVisible();
  await expect(
    merchantPage.getByRole('button', { name: '确认核销', exact: true }),
  ).not.toBeVisible();
  await merchantPage.locator('textarea').fill(validPayload);
  await merchantPage
    .getByRole('button', { name: '验证内容', exact: true })
    .click();
  await expect(
    merchantPage.getByRole('button', { name: '确认核销', exact: true }),
  ).toBeEnabled();
  await merchantPage.evaluate(async (source) => {
    const image = new Image();
    image.src = source!;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d')!.drawImage(image, 0, 0);
    const stream = canvas.captureStream(10);
    (window as any).testStream = stream;
    navigator.mediaDevices.getUserMedia = async () => stream;
  }, src);
  await merchantPage.getByRole('button', { name: '开启摄像头' }).click();
  await expect(
    merchantPage.getByRole('button', { name: '开启摄像头' }),
  ).toBeVisible();
  await expect
    .poll(() =>
      merchantPage.evaluate(() =>
        (window as any).testStream
          .getTracks()
          .every((track: MediaStreamTrack) => track.readyState === 'ended'),
      ),
    )
    .toBe(true);
  await expect(
    merchantPage.getByRole('button', { name: '确认核销', exact: true }),
  ).toBeEnabled();
  await merchantPage.screenshot({
    path: info.outputPath('merchant-redemption.png'),
    fullPage: true,
  });
  await merchantPage
    .getByRole('button', { name: '确认核销', exact: true })
    .click();
  await expect(
    merchantPage.getByText('核销成功，已核对回执与核销事件。'),
  ).toBeVisible();
  await expect(
    merchantPage.getByRole('button', { name: '确认核销', exact: true }),
  ).toBeDisabled();
  await expect(qr).not.toBeVisible({ timeout: 12_000 });
  await merchantPage
    .getByRole('button', { name: '重新验证', exact: true })
    .click();
  await expect(
    merchantPage.getByText('优惠券已核销。', { exact: true }),
  ).toBeVisible();
  await userPage.getByRole('button', { name: '关闭二维码' }).click();
  await userPage
    .getByRole('link', { name: '领取与使用记录', exact: true })
    .click();
  await expect(
    userPage.locator('tbody tr').filter({ hasText: name }),
  ).toHaveCount(2);
  await merchantPage
    .getByRole('link', { name: '核销记录', exact: true })
    .click();
  await merchantPage.getByLabel('活动 ID').fill(campaignId.toString());
  await merchantPage.getByRole('button', { name: '筛选', exact: true }).click();
  await expect(
    merchantPage.locator('tbody tr').filter({ hasText: name }),
  ).toHaveCount(1);
  await adminPage.getByRole('button', { name: '刷新目录' }).click();
  await adminPage
    .locator('tbody tr')
    .filter({ hasText: merchant })
    .getByRole('button', { name: '停用商家' })
    .click();
  await expect(adminPage.getByText('停用状态已确认。')).toBeVisible();
  await expect.poll(() => contract.isMerchant(merchant)).toBe(false);
  await userPage.evaluate(
    (account) => (window as any).testWallet.select(account),
    accounts[3],
  );
  await expect(userPage.locator('tbody tr')).toHaveCount(0);
  await userPage.evaluate(() => (window as any).testWallet.network('0x1'));
  await expect(
    userPage.getByText('钱包网络不符，请切换到 Hardhat Local（31337）。'),
  ).toBeVisible();
  await userPage.getByRole('button', { name: '切换网络', exact: true }).click();
  await expect(
    userPage.getByRole('button', { name: '切换网络', exact: true }),
  ).not.toBeVisible();
  await userPage.setViewportSize({ width: 390, height: 844 });
  await userPage.getByRole('link', { name: '领券广场' }).click();
  await expect(
    userPage.locator('article').filter({ hasText: name }),
  ).toBeVisible();
  expect(
    await userPage.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await userPage.screenshot({
    path: info.outputPath('user-mobile.png'),
    fullPage: true,
  });
  expect(pageErrors).toEqual([]);
  await Promise.all([
    adminPage.close(),
    merchantPage.close(),
    userPage.close(),
  ]);
});
test('未安装钱包仍可浏览活动，管理员深链接拒绝普通访问', async ({ page }) => {
  await page.goto('http://127.0.0.1:5173/');
  await expect(
    page.getByRole('heading', { name: '找到下一张好券' }),
  ).toBeVisible();
  await page.getByRole('button', { name: '连接钱包', exact: true }).click();
  await expect(
    page.getByText('未检测到钱包，请安装或启用 MetaMask。'),
  ).toBeVisible();
  await page.goto('http://127.0.0.1:5175/');
  await expect(
    page.getByText('请连接部署合约的管理员钱包。此页面仅管理员可操作。'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: '授权 / 恢复' })).not.toBeVisible();
});

test('停留创建页时授权和停用会自动更新操作资格', async ({ page }) => {
  const accounts = (await provider.send('eth_accounts', [])) as string[];
  const admin = contract.connect(
    await provider.getSigner(accounts[0]),
  ) as Contract;
  const merchant = accounts[5];
  await (await admin.setMerchantStatus(merchant, false)).wait();
  await wallet(page, merchant);
  await page.goto('http://127.0.0.1:5174/#create');
  await expect(
    page.getByRole('button', { name: '确认创建活动', exact: true }),
  ).toBeDisabled();
  await (await admin.setMerchantStatus(merchant, true)).wait();
  await expect(
    page.getByRole('button', { name: '确认创建活动', exact: true }),
  ).toBeEnabled();
  await (await admin.setMerchantStatus(merchant, false)).wait();
  await expect(
    page.getByRole('button', { name: '确认创建活动', exact: true }),
  ).toBeDisabled();
});


test('管理员入口与商家入口分离，普通商家不能管理授权', async ({ browser }) => {
  const accounts = await provider.send('eth_accounts', []);
  const merchant = await browser.newPage();
  const admin = await browser.newPage();
  await wallet(merchant, accounts[0]);
  await merchant.goto('http://127.0.0.1:5174/#admin');
  await expect(merchant.getByRole('heading', { name: '我的活动' })).toBeVisible();
  await expect(merchant.getByRole('link', { name: '商家管理' })).toHaveCount(0);
  await expect(merchant.getByLabel('商家钱包地址')).toHaveCount(0);
  await wallet(admin, accounts[1]);
  await admin.goto('http://127.0.0.1:5175/');
  await expect(admin.getByText('请连接部署合约的管理员钱包。此页面仅管理员可操作。')).toBeVisible();
  await expect(admin.getByRole('button', { name: '授权 / 恢复' })).toHaveCount(0);
  await expect(admin.getByRole('link', { name: '创建活动' })).toHaveCount(0);
  await merchant.close();
  await admin.close();
});
