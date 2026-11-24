<script setup lang="ts">
import { onMounted, ref, shallowRef, watch } from 'vue';
import { CouponClient } from './client';
import { HistoryList } from './lists';
import { date, money, uint } from './protocol';
import { usePage } from './usePage';
const props = defineProps<{
  client: CouponClient;
  mode: 'user' | 'merchant';
}>();
const { run, busy, error, notice, cancel, token } = usePage(props.client);
const history = shallowRef<HistoryList>();
const campaign = ref('');
const version = ref(0);
async function load(reset = false) {
  if (!props.client.state.account) return;
  if (reset) {
    cancel();
    history.value = undefined;
  }
  await run(async (guard) => {
    if (!history.value) {
      const trimmed = campaign.value.trim();
      history.value = new HistoryList(
        props.client,
        props.mode,
        props.client.state.account,
        trimmed ? uint(trimmed, true) : null,
        token(),
      );
    }
    try {
      await history.value.load();
    } finally {
      guard();
      version.value++;
    }
  });
}
async function copy(hash: string) {
  await run(async () => {
    await navigator.clipboard.writeText(hash);
    notice.value = '已复制交易哈希。';
  });
}
watch(
  () => [props.client.state.account, props.client.state.revision],
  () => {
    cancel();
    history.value = undefined;
    void load();
  },
);
onMounted(() => {
  void load();
});
</script>
<template>
  <section :data-version="version">
    <div class="page-heading">
      <div>
        <h1>{{ mode === 'user' ? '领取与使用记录' : '核销记录' }}</h1>
        <p>查询当前钱包在本次部署中的真实链上记录。</p>
      </div>
      <button :disabled="busy" @click="load(true)">刷新记录</button>
    </div>
    <p v-if="!client.state.account" class="empty">连接钱包后查看你的记录。</p>
    <template v-else>
      <form class="toolbar" @submit.prevent="load(true)">
        <label
          >活动 ID
          <input
            v-model="campaign"
            inputmode="numeric"
            placeholder="全部活动" /></label
        ><button :disabled="busy">筛选</button>
      </form>
      <p v-if="error" class="alert" role="alert">
        {{ error }} <button :disabled="busy" @click="load()">重试</button>
      </p>
      <p v-if="notice" role="status">{{ notice }}</p>
      <div v-if="history?.rows.length" class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>操作 / 活动</th>
              <th>优惠券</th>
              <th>面额</th>
              <th>时间</th>
              <th>链上凭证</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in history?.rows" :key="row.key">
              <td>
                <span class="badge">{{ row.kind }}</span> {{ row.name
                }}<small>活动 #{{ row.campaignId }}</small>
              </td>
              <td>
                #{{ row.couponId
                }}<small
                  class="hash"
                  :title="mode === 'user' ? row.merchant : row.owner"
                  >{{
                    mode === 'user'
                      ? `商家 ${row.merchant}`
                      : `持券 ${row.owner}`
                  }}</small
                >
              </td>
              <td>¥{{ money(row.faceValue) }}</td>
              <td>{{ date(row.timestamp) }}</td>
              <td>
                <small>区块 {{ row.block }}</small
                ><span class="hash">{{ row.hash }}</span
                ><button class="text-button" @click="copy(row.hash)">
                  复制哈希
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="busy" role="status">正在读取链上记录…</p>
      <p v-else-if="!error && !history?.rows.length" class="empty">
        {{
          history?.done
            ? '没有符合条件的记录。'
            : '已扫描范围暂未找到记录，仍有更早历史。'
        }}
      </p>
      <div class="load-more">
        <span v-if="history?.initialized"
          >快照区块 {{ history.upper
          }}<template v-if="history.scannedTo !== null"
            >，已扫描至 {{ history.scannedTo }}</template
          >。{{
            history.done ? '历史已完整读取。' : '历史尚未全部读取。'
          }}</span
        ><button
          v-if="history && !history.done"
          :disabled="busy"
          @click="load()"
        >
          继续加载
        </button>
      </div>
    </template>
  </section>
</template>
