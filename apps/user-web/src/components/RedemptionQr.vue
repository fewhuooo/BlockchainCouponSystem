<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import QRCode from 'qrcode';
import { client } from '../contracts';
import { errorText } from '../../../../shared/frontend/client';
import type {
  CouponRow,
  Redemption,
} from '../../../../shared/frontend/protocol';
const props = defineProps<{ row: CouponRow }>();
const emit = defineEmits<{ close: [] }>();
const payload = ref<Redemption>();
const image = ref('');
const status = ref('点击生成，请钱包签署本次使用授权。');
const verified = ref(false);
const busy = ref(false);
const now = ref(BigInt(Math.floor(Date.now() / 1000)));
let generation = 0;
let validationEpoch = 0;
let lastVerified = 0;
let lastAttempt = 0;
let blockTime = 0n;
let checking = false;
let disposed = false;
const eventContract = client.contract;
const redeemedFilter = eventContract.filters.CouponRedeemed(
  props.row.coupon.id,
);
const merchantFilter = eventContract.filters.MerchantStatusChanged(
  props.row.campaign.merchant,
);
const changed = () => {
  validationEpoch++;
  hide();
  status.value = '链上状态已变化，正在复核…';
  void recheck();
};
const remaining = computed(() =>
  payload.value ? Number(BigInt(payload.value.deadline) - now.value) : 0,
);
const visible = computed(
  () => verified.value && !!image.value && remaining.value > 0,
);
function hide() {
  verified.value = false;
}
async function recheck() {
  if (!payload.value || checking || document.hidden) return;
  checking = true;
  lastAttempt = Date.now();
  const current = generation;
  const epoch = validationEpoch;
  try {
    await client.validateOwnQr(payload.value);
    const clock = await client.clock();
    if (current !== generation || epoch !== validationEpoch || document.hidden)
      return;
    blockTime = clock.blockTime;
    now.value = clock.effectiveNow;
    if (now.value >= BigInt(payload.value.deadline))
      throw new Error('授权已到期，请主动重新生成。');
    lastVerified = Date.now();
    verified.value = true;
    status.value = '请向所属商家出示二维码';
  } catch (e) {
    if (current === generation && epoch === validationEpoch) {
      hide();
      status.value = errorText(e);
    }
  } finally {
    checking = false;
  }
}
async function generate() {
  if (busy.value) return;
  const current = ++generation;
  hide();
  payload.value = undefined;
  image.value = '';
  busy.value = true;
  status.value = '等待钱包签名，消息签名不消耗 Gas…';
  try {
    const q = await client.sign(props.row.coupon.id);
    const png = await QRCode.toDataURL(JSON.stringify(q), {
      width: 420,
      margin: 4,
      errorCorrectionLevel: 'M',
    });
    if (current !== generation) return;
    payload.value = q;
    image.value = png;
    await recheck();
  } catch (e) {
    if (current === generation) status.value = errorText(e);
  } finally {
    if (current === generation) busy.value = false;
  }
}
function restore() {
  validationEpoch++;
  hide();
  if (!document.hidden && payload.value && !busy.value) {
    status.value = '正在重新确认状态…';
    void recheck();
  }
}
const off = client.onInvalidate(() => {
  generation++;
  hide();
  emit('close');
});
let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  for (const filter of [redeemedFilter, merchantFilter]) {
    void eventContract
      .on(filter, changed)
      .then(() => {
        if (disposed) void eventContract.off(filter, changed);
      })
      .catch(() => {
        /* bounded polling remains active */
      });
  }
  document.addEventListener('visibilitychange', restore);
  window.addEventListener('pageshow', restore);
  timer = setInterval(() => {
    // No authorization exists while idle/signing: preserve the prompt or error.
    if (!payload.value || busy.value) return;
    const system = BigInt(Math.floor(Date.now() / 1000));
    now.value = system > blockTime ? system : blockTime;
    if (document.hidden || (payload.value && remaining.value <= 0)) {
      hide();
      if (remaining.value <= 0) status.value = '授权已到期，请主动重新生成。';
      return;
    }
    if (verified.value && Date.now() - lastVerified >= 5000) {
      hide();
      status.value = '状态未确认，正在复核…';
    }
    if (Date.now() - lastAttempt >= 4000) void recheck();
  }, 250);
});
onBeforeUnmount(() => {
  disposed = true;
  generation++;
  clearInterval(timer);
  off();
  for (const filter of [redeemedFilter, merchantFilter])
    void eventContract.off(filter, changed);
  document.removeEventListener('visibilitychange', restore);
  window.removeEventListener('pageshow', restore);
});
</script>
<template>
  <div class="overlay" @click.self="emit('close')" @keydown.esc="emit('close')">
    <section
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-title"
      tabindex="-1"
    >
      <div class="dialog-header">
        <h2 id="qr-title">使用优惠券 #{{ row.coupon.id }}</h2>
        <button autofocus aria-label="关闭二维码" @click="emit('close')">
          关闭
        </button>
      </div>
      <p>{{ row.campaign.name }}</p>
      <img
        v-if="visible"
        class="qr-image"
        :src="image"
        alt="本次使用授权二维码"
      />
      <p class="qr-status" role="status">
        {{ status
        }}<strong v-if="visible" style="display: block"
          >剩余 {{ remaining }} 秒</strong
        >
      </p>
      <button class="primary" :disabled="busy" @click="generate">
        {{ busy ? '等待签名…' : payload ? '重新签名生成' : '签名生成二维码' }}
      </button>
      <a
        v-if="visible"
        :href="image"
        :download="`coupon-${row.coupon.id}.png`"
        style="margin-left: 16px"
        >保存二维码图片</a
      >
      <p class="meta" style="margin-top: 16px">
        仅所属商家可核销。关闭二维码不会撤销已签署授权，截图在原有效期内仍可使用。
      </p>
    </section>
  </div>
</template>
