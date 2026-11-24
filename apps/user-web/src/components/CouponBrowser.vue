<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { client } from '../contracts';
import { ReverseList } from '../../../../shared/frontend/lists';
import {
  date,
  money,
  short,
  statusReasons,
  type CampaignRow,
  type CouponRow,
} from '../../../../shared/frontend/protocol';
import { usePage } from '../../../../shared/frontend/usePage';
import RedemptionQr from './RedemptionQr.vue';
const props = defineProps<{ personal?: boolean }>();
const { run, busy, error, notice, cancel, token } = usePage(client);
const list = shallowRef<ReverseList<CampaignRow | CouponRow>>();
const version = ref(0);
const onlyAvailable = ref(false);
const detail = ref<CampaignRow | CouponRow>();
const qr = ref<CouponRow>();
const now = ref(BigInt(Math.floor(Date.now() / 1000)));
const health = ref('');
const rows = computed(() => {
  version.value;
  return (list.value?.rows ?? []).filter(
    (row) => !onlyAvailable.value || reasons(row).length === 0,
  );
});
function reasons(row: CampaignRow | CouponRow) {
  return statusReasons(
    row,
    now.value,
    'coupon' in row ? row.coupon : undefined,
  );
}
async function load(reset = false) {
  if (props.personal && !client.state.account) return;
  if (reset) {
    cancel();
    list.value = undefined;
  }
  await run(async (guard) => {
    if (!list.value)
      list.value = new ReverseList(
        client,
        props.personal ? 'coupons' : 'campaigns',
        client.state.account,
        token(),
      );
    try {
      await list.value.load(
        (row) => !onlyAvailable.value || reasons(row).length === 0,
      );
    } finally {
      guard();
      version.value++;
    }
  });
}
async function claim(row: CampaignRow) {
  await run(async (guard) => {
    if (!client.state.account) {
      await client.connect();
      return;
    }
    const owner = client.state.account;
    const id = row.campaign.id;
    const result = await client.transact(
      'claimCoupon',
      [id],
      'CouponClaimed',
      async () => {
        const fresh = await client.campaign(id);
        const clock = await client.clock();
        const why = statusReasons(fresh, clock.effectiveNow);
        if (why.length) throw new Error(why.join('、'));
      },
      (args) =>
        args.campaignId === id &&
        String(args.owner).toLowerCase() === owner.toLowerCase(),
      guard,
    );
    guard();
    const couponId = result.eventArgs?.couponId;
    notice.value =
      couponId !== undefined
        ? `领取成功，可在“我的优惠券”查看。优惠券 ID：#${couponId}`
        : '领取成功，可在“我的优惠券”查看。';
    detail.value = undefined;
    list.value = new ReverseList(
      client,
      'campaigns',
      client.state.account,
      token(),
    );
    await list.value.load(
      (row) => !onlyAvailable.value || reasons(row).length === 0,
    );
    guard();
    version.value++;
  });
}
watch(
  () => [client.state.account, client.state.revision],
  () => {
    cancel();
    list.value = undefined;
    detail.value = undefined;
    qr.value = undefined;
    void load();
  },
);
watch(onlyAvailable, () => {
  void load(true);
});
let timer: ReturnType<typeof setInterval>;
let polling = false;
onMounted(() => {
  void load();
  timer = setInterval(async () => {
    now.value = BigInt(Math.floor(Date.now() / 1000));
    if (polling || document.hidden || !client.config || busy.value) return;
    polling = true;
    const guard = token();
    try {
      await client.assertInstance();
      const clock = await client.clock();
      guard();
      now.value = clock.effectiveNow;
      health.value = '';
      const current = list.value;
      if (current) {
        await current.refresh();
        guard();
        if (list.value === current) {
          version.value++;
        }
      }
    } catch {
      try {
        guard();
        health.value = '实时状态未确认，请刷新重试。';
      } catch {
        /* stale */
      }
    } finally {
      polling = false;
    }
  }, 5000);
});
onBeforeUnmount(() => clearInterval(timer));
</script>
<template>
  <section :data-version="version">
    <div class="page-heading">
      <div>
        <h1>{{ personal ? '我的优惠券' : '找到下一张好券' }}</h1>
        <p>
          {{
            personal
              ? '每一张券都属于你的钱包。准备使用时，再签名生成二维码。'
              : '浏览商家发行的优惠券，领取后向所属商家出示使用授权。'
          }}
        </p>
      </div>
      <button :disabled="busy" @click="load(true)">刷新</button>
    </div>
    <p v-if="personal && !client.state.account" class="empty">
      连接钱包后查看你的优惠券。
    </p>
    <template v-else>
      <div class="toolbar">
        <label class="check"
          ><input v-model="onlyAvailable" type="checkbox" />{{
            personal ? '仅看可用' : '仅看可领取'
          }}</label
        ><span class="muted">最新{{ personal ? '领取' : '发行' }}在前</span>
      </div>
      <p v-if="error" role="alert" class="alert">
        {{ error }} <button :disabled="busy" @click="load()">重试</button>
      </p>
      <p v-if="health" class="alert">{{ health }}</p>
      <p v-if="notice" role="status" class="success">{{ notice }}</p>
      <div class="ticket-grid">
        <article
          v-for="row in rows"
          :key="('coupon' in row ? row.coupon.id : row.campaign.id).toString()"
          class="ticket"
        >
          <div class="ticket-main">
            <small>{{
              'coupon' in row
                ? `优惠券 #${row.coupon.id}`
                : `活动 #${row.campaign.id}`
            }}</small>
            <h2>{{ row.campaign.name }}</h2>
            <span :title="row.campaign.merchant" class="meta"
              >商家 {{ short(row.campaign.merchant) }}</span
            >
            <div class="ticket-value">
              <small>¥</small>{{ money(row.campaign.faceValue) }}
            </div>
            <div class="badges">
              <span
                v-for="reason in reasons(row)"
                :key="reason"
                class="badge"
                >{{ reason }}</span><span
                v-if="!reasons(row).length"
                class="badge good"
                >{{ personal ? '可使用' : '可领取' }}</span
              >
            </div>
            <p class="meta">有效期至 {{ date(row.campaign.expiresAt) }}</p>
            <template v-if="!personal">
              <p class="meta">
                剩余 {{ row.campaign.totalSupply - row.campaign.claimedCount }} /
                {{ row.campaign.totalSupply }} 张
              </p>
              <div class="supply-bar" aria-hidden="true">
                <span
                  :style="{
                    width: `${
                      row.campaign.totalSupply > 0n
                        ? Math.min(
                            100,
                            Math.max(
                              0,
                              Number(
                                (row.campaign.claimedCount * 100n) /
                                  row.campaign.totalSupply,
                              ),
                            ),
                          )
                        : 0
                    }%`,
                  }"
                />
              </div>
            </template>
            <p v-else-if="'coupon' in row && row.coupon.redeemed" class="meta">
              核销于 {{ date(row.coupon.redeemedAt) }}
            </p>
          </div>
          <div class="ticket-bottom">
            <button class="text-button" @click="detail = row">查看详情</button>
            <button
              v-if="'coupon' in row"
              class="primary"
              :disabled="
                busy ||
                !!health ||
                reasons(row).length > 0 ||
                !client.state.supported
              "
              @click="qr = row"
            >
              出示使用码
            </button>
            <button
              v-else
              class="primary"
              :disabled="
                busy ||
                client.state.busy ||
                client.state.uncertain ||
                !!health ||
                reasons(row).length > 0 ||
                (!!client.state.account &&
                  (!client.state.supported ||
                    client.state.walletChain !== BigInt(client.chainId)))
              "
              @click="claim(row)"
            >
              {{ client.state.account ? '领取优惠券' : '连接后领取' }}
            </button>
          </div>
        </article>
      </div>
      <p v-if="busy" role="status">正在读取链上数据…</p>
      <p v-else-if="!error && !rows.length" class="empty">
        {{
          list?.initialized && list.end === 0n
            ? '暂无符合条件的优惠券。'
            : '当前已加载范围无匹配项，可继续加载。'
        }}
      </p>
      <div class="load-more">
        <span v-if="list?.initialized"
          >{{ list.end === 0n ? '已读取全部记录' : '还有更早记录未读取' }} · 共
          {{ list.total }} {{ personal ? '张券' : '个活动' }}</span
        ><button v-if="list && list.end > 0n" :disabled="busy" @click="load()">
          继续加载
        </button>
      </div>
    </template>
    <div
      v-if="detail"
      class="overlay"
      @click.self="detail = undefined"
      @keydown.esc="detail = undefined"
    >
      <section
        class="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="detail-title"
      >
        <div class="dialog-header">
          <h2 id="detail-title">{{ detail.campaign.name }}</h2>
          <button autofocus @click="detail = undefined">关闭</button>
        </div>
        <dl class="detail-list">
          <dt>活动 ID</dt>
          <dd>#{{ detail.campaign.id }}</dd>
          <dt>商家地址</dt>
          <dd>{{ detail.campaign.merchant }}</dd>
          <dt>商家状态</dt>
          <dd>{{ detail.active ? '已授权' : '已停用' }}</dd>
          <dt>当前状态</dt>
          <dd>
            <div class="badges" style="margin: 0">
              <span
                v-for="reason in reasons(detail)"
                :key="reason"
                class="badge"
                >{{ reason }}</span
              ><span v-if="!reasons(detail).length" class="badge good">{{
                'coupon' in detail ? '可使用' : '可领取'
              }}</span>
            </div>
          </dd>
          <dt>面额</dt>
          <dd>¥{{ money(detail.campaign.faceValue) }}</dd>
          <dt>发行 / 领取</dt>
          <dd>
            {{ detail.campaign.totalSupply }} /
            {{ detail.campaign.claimedCount }}
          </dd>
          <dt>截止时间</dt>
          <dd>{{ date(detail.campaign.expiresAt) }}</dd>
          <template v-if="'coupon' in detail"
            ><dt>持券钱包</dt>
            <dd>{{ detail.coupon.owner }}</dd>
            <dt>领取时间</dt>
            <dd>{{ date(detail.coupon.claimedAt) }}</dd>
            <template v-if="detail.coupon.redeemed"
              ><dt>核销时间</dt>
              <dd>{{ date(detail.coupon.redeemedAt) }}</dd>
              <dt>核销商家</dt>
              <dd>{{ detail.coupon.redeemedBy }}</dd></template
            ></template
          >
        </dl>
        <p class="muted">
          活动条款创建后固定，优惠券不可转让。操作前会重新核对链上状态。
        </p>
      </section>
    </div>
    <RedemptionQr v-if="qr" :row="qr" @close="qr = undefined" />
  </section>
</template>
