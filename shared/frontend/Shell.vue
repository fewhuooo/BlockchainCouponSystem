<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { CouponClient, errorText, StaleContext } from './client';
import { short } from './protocol';
const props = defineProps<{ client: CouponClient; merchant?: boolean; admin?: boolean }>();
const wrongNetwork = computed(() =>
  Boolean(
    props.client.state.walletChain &&
      props.client.state.walletChain !== BigInt(props.client.chainId),
  ),
);
const error = ref('');
const working = ref(false);
async function action(fn: () => Promise<unknown>) {
  working.value = true;
  error.value = '';
  try {
    await fn();
  } catch (e) {
    if (!(e instanceof StaleContext)) error.value = errorText(e);
  } finally {
    working.value = false;
  }
}
let timer: ReturnType<typeof setInterval>;
let refreshing = false;
async function refreshWallet() {
  if (
    refreshing ||
    working.value ||
    props.client.state.busy ||
    document.hidden ||
    !props.client.state.account
  )
    return;
  refreshing = true;
  const revision = props.client.state.revision;
  try {
    await props.client.connect(false);
  } catch (e) {
    if (
      revision === props.client.state.revision &&
      !(e instanceof StaleContext)
    ) {
      props.client.state.supported = false;
      props.client.state.walletError = `钱包状态未确认：${errorText(e)}`;
    }
  } finally {
    refreshing = false;
  }
}
onMounted(() => {
  void action(() => props.client.initialize());
  timer = setInterval(() => {
    void refreshWallet();
  }, 4000);
  window.addEventListener('pageshow', refreshWallet);
  document.addEventListener('visibilitychange', refreshWallet);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  window.removeEventListener('pageshow', refreshWallet);
  document.removeEventListener('visibilitychange', refreshWallet);
  props.client.destroy();
});
</script>
<template>
  <div class="app-shell" :class="{ 'merchant-theme': merchant, 'admin-theme': admin }">
    <header class="topbar">
      <div class="topbar-inner">
        <a class="brand" href="#"
          ><span class="brand-mark">券</span
          ><span
            >链上优惠券<small>{{
              admin ? '管理员控制台' : merchant ? '商家工作台' : '领券与使用'
            }}</small></span
          ></a
        >
        <div class="wallet-actions">
          <span class="network-dot" :class="{ warn: wrongNetwork }">{{
            wrongNetwork ? '网络不符' : '本地测试网'
          }}</span>
          <button
            v-if="wrongNetwork"
            :disabled="working"
            @click="action(() => client.switchNetwork())"
          >
            切换网络
          </button>
          <button
            class="wallet"
            :title="client.state.account"
            :disabled="working"
            @click="action(() => client.connect())"
          >
            {{
              working
                ? '正在连接…'
                : client.state.account
                  ? short(client.state.account)
                  : '连接钱包'
            }}
          </button>
        </div>
      </div>
    </header>
    <div class="app-body">
      <slot name="navigation" />
      <main>
        <div
          v-if="error || client.state.walletError"
          role="alert"
          class="alert"
        >
          {{ error || client.state.walletError }}
        </div>
        <div v-if="!client.config" class="empty">
          <h2>链上服务尚未配置</h2>
          <p>完成本地合约部署后刷新页面，即可读取活动与优惠券。</p>
        </div>
        <div
          v-if="client.state.transactionText"
          class="transaction"
          aria-live="polite"
        >
          <small style="display: block">最近一次钱包交易</small>
          <strong>{{ client.state.transactionText }}</strong><span
            v-if="client.state.transaction"
            class="hash"
            >{{ client.state.transaction }}</span
          ><button
            v-if="client.state.uncertain"
            :disabled="working"
            @click="action(() => client.checkPending())"
          >
            查询交易回执
          </button>
        </div>
        <slot />
      </main>
    </div>
    <footer>
      <div class="footer-inner">
        时间以香港时间（UTC+8）展示。面额为人民币，链上操作使用本地测试 ETH 支付
        Gas。
      </div>
    </footer>
  </div>
</template>
