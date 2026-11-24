<script setup lang="ts">
import {
  computed,
  onMounted,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { client } from '../contracts';
import { ReverseList } from '../../../../shared/frontend/lists';
import {
  date,
  money,
  moneyInput,
  uint,
  type CampaignRow,
} from '../../../../shared/frontend/protocol';
import { usePage } from '../../../../shared/frontend/usePage';
const props = defineProps<{ create?: boolean }>();
const { run, busy, error, notice, cancel, token } = usePage(client);
const list = shallowRef<ReverseList<CampaignRow>>();
const version = ref(0);
const filter = ref('all');
const name = ref('');
const value = ref('');
const supply = ref('');
const expiry = ref('');
const now = ref(BigInt(Math.floor(Date.now() / 1000)));
function matches(row: CampaignRow) {
  const expired = now.value >= row.campaign.expiresAt;
  if (filter.value === 'active') return row.active && !expired;
  if (filter.value === 'expired') return expired;
  if (filter.value === 'disabled') return !row.active;
  return true;
}
const rows = computed(() => {
  version.value;
  return list.value?.rows.filter(matches) ?? [];
});
async function load(reset = false) {
  if (!client.state.account || props.create) return;
  if (reset) {
    cancel();
    list.value = undefined;
  }
  await run(async (guard) => {
    await client.refreshRoles();
    guard();
    if (!list.value)
      list.value = new ReverseList(
        client,
        'merchant',
        client.state.account,
        token(),
      );
    try {
      await list.value.load(matches);
    } finally {
      guard();
      version.value++;
    }
  });
}
function setExpiryOffset(hours: number) {
  const target = new Date(
    Date.now() + 8 * 3600_000 + hours * 3600_000,
  );
  expiry.value = target.toISOString().slice(0, 16);
}
async function createCampaign() {
  await run(async (guard) => {
    const title = name.value.trim();
    if (!title || new TextEncoder().encode(title).length > 120)
      throw new Error('活动名称须为 1～120 个 UTF-8 字节。');
    const amount = moneyInput(value.value);
    const count = uint(supply.value, true);
    const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(expiry.value)
      ? `${expiry.value}:00`
      : expiry.value;
    const milliseconds = Date.parse(`${normalized}+08:00`);
    if (!Number.isFinite(milliseconds)) throw new Error('请选择有效截止时间。');
    const deadline = BigInt(Math.floor(milliseconds / 1000));
    const merchant = client.state.account;
    const result = await client.transact(
      'createCampaign',
      [title, amount, count, deadline],
      'CampaignCreated',
      async () => {
        if (!(await client.contract.isMerchant(merchant)))
          throw new Error('当前商家尚未授权或已停用。');
        if (deadline <= (await client.clock()).effectiveNow)
          throw new Error('截止时间须晚于当前时间。');
      },
      (args) =>
        String(args.merchant).toLowerCase() === merchant.toLowerCase() &&
        args.name === title &&
        args.faceValue === amount &&
        args.totalSupply === count &&
        args.expiresAt === deadline,
      guard,
    );
    guard();
    const campaignId = result.eventArgs?.campaignId;
    notice.value =
      campaignId !== undefined
        ? `活动创建成功，可在“我的活动”查看。活动 ID：#${campaignId}`
        : '活动创建成功，可在“我的活动”查看。';
    name.value = '';
    value.value = '';
    supply.value = '';
    expiry.value = '';
  });
}
watch(
  () => [client.state.account, client.state.revision],
  () => {
    cancel();
    list.value = undefined;
    void load();
  },
);
watch(filter, () => {
  void load(true);
});
let clockTimer: ReturnType<typeof setInterval>;
onMounted(() => {
  void load();
  clockTimer = setInterval(() => {
    now.value = BigInt(Math.floor(Date.now() / 1000));
  }, 1000);
});
onBeforeUnmount(() => clearInterval(clockTimer));
</script>
<template>
  <section :data-version="version">
    <div class="page-heading">
      <div>
        <h1>{{ create ? '创建优惠券活动' : '我的活动' }}</h1>
        <p>
          {{
            create
              ? '设置固定面额、数量与有效期。活动创建后条款不可修改。'
              : '查看发行、领取与核销情况，保留到期及停用后的活动记录。'
          }}
        </p>
      </div>
      <button v-if="!create" :disabled="busy" @click="load(true)">
        刷新活动
      </button>
    </div>
    <p v-if="error" role="alert" class="alert">
      {{ error
      }}<button v-if="!create" :disabled="busy" @click="load()">重试</button>
    </p>
    <p v-if="notice" role="status" class="success">{{ notice }}</p>
    <p v-if="!client.state.account" class="empty">请先连接商家钱包。</p>
    <template v-else
      ><p class="account-line">
        {{
          client.state.merchant
            ? '商家已授权，可以创建活动与核销。'
            : '商家未授权或已停用，仍可查询已有活动与记录。请联系管理员授权。'
        }}
      </p>
      <form v-if="create" class="form-panel" @submit.prevent="createCampaign">
        <label
          >活动名称<input
            v-model="name"
            :disabled="busy"
            required
            placeholder="例如：校园书店阅读优惠"
          /><small>最多 120 个 UTF-8 字节</small></label
        >
        <div class="form-row">
          <label
            >面额（人民币元）<input
              v-model="value"
              :disabled="busy"
              required
              inputmode="decimal"
              placeholder="10.00" /></label
          ><label
            >发行数量（张）<input
              v-model="supply"
              :disabled="busy"
              required
              inputmode="numeric"
              placeholder="100"
          /></label>
        </div>
        <label
          >统一截止时间（UTC+8）<input
            v-model="expiry"
            :disabled="busy"
            type="datetime-local"
            required
          />
          <div class="preset-row">
            <button
              type="button"
              class="text-button"
              :disabled="busy"
              @click="setExpiryOffset(1)"
            >
              +1 小时</button
            ><button
              type="button"
              class="text-button"
              :disabled="busy"
              @click="setExpiryOffset(24)"
            >
              +24 小时</button
            ><button
              type="button"
              class="text-button"
              :disabled="busy"
              @click="setExpiryOffset(24 * 7)"
            >
              +7 天
            </button>
          </div>
          <small>领取和核销均须在截止时间前完成。</small></label
        >
        <p class="meta">商家钱包支付交易 Gas，面额不会作为 ETH 转账。</p>
        <button
          class="primary"
          :disabled="
            busy ||
            client.state.busy ||
            client.state.uncertain ||
            !client.state.merchant ||
            !client.state.supported
          "
        >
          {{ busy ? '正在提交…' : '确认创建活动' }}
        </button>
      </form>
      <template v-else
        ><div class="toolbar">
          <label
            >活动状态<select v-model="filter">
              <option value="all">全部状态</option>
              <option value="active">未到期且商家已授权</option>
              <option value="expired">已到期</option>
              <option value="disabled">商家已停用</option>
            </select></label
          >
        </div>
        <div v-if="rows.length" class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>活动</th>
                <th>面额</th>
                <th>发行 / 领取 / 剩余</th>
                <th>已核销</th>
                <th>有效期与状态</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in rows" :key="row.campaign.id.toString()">
                <td>
                  {{ row.campaign.name }}<small>#{{ row.campaign.id }}</small>
                </td>
                <td>¥{{ money(row.campaign.faceValue) }}</td>
                <td>
                  {{ row.campaign.totalSupply }} /
                  {{ row.campaign.claimedCount }} /
                  {{ row.campaign.totalSupply - row.campaign.claimedCount }}
                </td>
                <td>{{ row.campaign.redeemedCount }}</td>
                <td>
                  {{ date(row.campaign.expiresAt) }}
                  <div class="badges">
                    <span v-if="!row.active" class="badge">商家停用</span
                    ><span v-if="row.campaign.expiresAt <= now" class="badge"
                      >已到期</span
                    ><span
                      v-if="
                        row.campaign.claimedCount === row.campaign.totalSupply
                      "
                      class="badge"
                      >已领完</span
                    >
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="busy" role="status">正在读取活动…</p>
        <p v-else-if="!error && !rows.length" class="empty">
          {{
            list?.initialized && list.end === 0n
              ? '暂无符合条件的活动。'
              : '已读取范围无匹配活动，还有更早记录。'
          }}
        </p>
        <div class="load-more">
          <span v-if="list?.initialized"
            >{{
              list.end === 0n ? '已完整读取' : '尚有更早活动未读取'
            }} · 共 {{ list.total }} 个活动</span
          ><button
            v-if="list && list.end > 0n"
            :disabled="busy"
            @click="load()"
          >
            继续加载
          </button>
        </div></template
      >
    </template>
  </section>
</template>
