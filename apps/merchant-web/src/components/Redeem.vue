<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { client } from '../contracts';
import {
  date,
  money,
  parseQr,
  type CouponRow,
  type Redemption,
} from '../../../../shared/frontend/protocol';
import { usePage } from '../../../../shared/frontend/usePage';
import { errorText } from '../../../../shared/frontend/client';
const { run, busy, error, notice, cancel } = usePage(client);
const raw = ref('');
const row = ref<CouponRow>();
const payload = ref<Redemption>();
const valid = ref(false);
const now = ref(BigInt(Math.floor(Date.now() / 1000)));
const remaining = computed(() =>
  payload.value ? Number(BigInt(payload.value.deadline) - now.value) : 0,
);
const camera = ref(false);
const cameraError = ref('');
const video = ref<HTMLVideoElement>();
let stream: MediaStream | undefined;
let frame = 0;
let generation = 0;
function stop() {
  generation++;
  cancelAnimationFrame(frame);
  stream?.getTracks().forEach((track) => track.stop());
  stream = undefined;
  camera.value = false;
}
async function inspect(text = raw.value) {
  stop();
  row.value = undefined;
  payload.value = undefined;
  valid.value = false;
  await run(async (guard) => {
    const q = parseQr(text, client.deployment);
    await client.assertInstance();
    const detail = await client.coupon(BigInt(q.couponId));
    guard();
    row.value = detail;
    payload.value = q;
    await client.validateQr(q);
    guard();
    valid.value = true;
    notice.value = '签名和链上状态有效，请核对详情后确认核销。';
  });
}
async function startCamera() {
  stop();
  cameraError.value = '';
  const current = generation;
  try {
    if (!navigator.mediaDevices?.getUserMedia)
      throw new Error('当前浏览器不支持摄像头，请上传二维码图片。');
    const media = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
    });
    if (current !== generation) {
      media.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = media;
    const { default: jsQR } = await import('jsqr');
    if (current !== generation) {
      media.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = media;
    camera.value = true;
    await nextTick();
    if (!video.value || current !== generation) {
      stop();
      return;
    }
    video.value.srcObject = media;
    await video.value.play();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    let last = 0;
    const scan = (time: number) => {
      if (current !== generation || !video.value) return;
      if (time - last > 160 && video.value.readyState >= 2) {
        last = time;
        const scale = Math.min(1, 1200 / video.value.videoWidth);
        canvas.width = Math.floor(video.value.videoWidth * scale);
        canvas.height = Math.floor(video.value.videoHeight * scale);
        if (canvas.width && canvas.height) {
          ctx.drawImage(video.value, 0, 0, canvas.width, canvas.height);
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const qr = jsQR(data.data, data.width, data.height);
          if (qr) {
            raw.value = qr.data;
            void inspect(qr.data);
            return;
          }
        }
      }
      frame = requestAnimationFrame(scan);
    };
    frame = requestAnimationFrame(scan);
  } catch (e) {
    if (current === generation) {
      stop();
      cameraError.value =
        (e as Error).name === 'NotAllowedError'
          ? '摄像头权限被拒绝，请允许访问或上传图片。'
          : errorText(e);
    }
  }
}
async function upload(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  stop();
  cameraError.value = '';
  const current = generation;
  try {
    if (file.size > 15 * 1024 * 1024) throw new Error('图片不能超过 15 MB。');
    const { default: jsQR } = await import('jsqr');
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const qr = jsQR(data.data, data.width, data.height);
    if (!qr) throw new Error('未识别到二维码，请上传清晰、完整的图片。');
    if (current !== generation) return;
    raw.value = qr.data;
    await inspect(qr.data);
  } catch (e) {
    if (current === generation) cameraError.value = errorText(e);
  } finally {
    input.value = '';
  }
}
async function redeem() {
  const q = payload.value;
  if (!q || !valid.value) return;
  await run(async (guard) => {
    const merchant = client.state.account;
    const owner = row.value?.coupon.owner.toLowerCase();
    await client.transact(
      'redeemCoupon',
      [BigInt(q.couponId), BigInt(q.issuedAt), BigInt(q.deadline), q.signature],
      'CouponRedeemed',
      async () => {
        await client.validateQr(q);
      },
      (args) =>
        args.couponId === BigInt(q.couponId) &&
        String(args.merchant).toLowerCase() === merchant.toLowerCase() &&
        String(args.owner).toLowerCase() === owner,
      guard,
    );
    guard();
    valid.value = false;
    const updated = await client.coupon(BigInt(q.couponId));
    guard();
    row.value = updated;
    notice.value = '核销成功，已核对回执与核销事件。';
  });
}
watch(raw, () => {
  valid.value = false;
});
watch(
  () => [client.state.account, client.state.revision],
  () => {
    stop();
    cancel();
    raw.value = '';
    row.value = undefined;
    payload.value = undefined;
    valid.value = false;
  },
);
const timer = setInterval(() => {
  now.value = BigInt(Math.floor(Date.now() / 1000));
  if (
    valid.value &&
    payload.value &&
    now.value >= BigInt(payload.value.deadline)
  ) {
    valid.value = false;
    notice.value = '授权已到期，请用户重新生成二维码。';
  }
}, 1000);
onBeforeUnmount(() => {
  stop();
  clearInterval(timer);
});
</script>
<template>
  <section>
    <div class="page-heading">
      <div>
        <h1>验证与核销</h1>
        <p>扫描使用授权，核对券与持有人，再确认核销。</p>
      </div>
    </div>
    <p v-if="!client.state.account" class="empty">请先连接所属商家的钱包。</p>
    <div v-else class="split">
      <div class="panel">
        <h2>识别使用码</h2>
        <div class="button-row">
          <button :disabled="busy" @click="camera ? stop() : startCamera()">
            {{ camera ? '停止摄像头' : '开启摄像头' }}</button><label
            class="upload-label"
            >上传图片<input
              class="sr-only"
              type="file"
              accept="image/*"
              :disabled="busy"
              @change="upload"
          /></label>
        </div>
        <video
          v-if="camera"
          ref="video"
          class="scan-video"
          muted
          playsinline
          aria-label="摄像头预览"
        ></video>
        <p v-if="camera" class="meta">
          将完整二维码放入画面；识别成功后自动停止扫描。
        </p>
        <p v-if="cameraError" class="alert" role="alert">{{ cameraError }}</p>
        <details style="margin-top: 24px">
          <summary>粘贴二维码内容</summary>
          <form @submit.prevent="inspect()">
            <label
              >授权 JSON<textarea
                :disabled="busy"
                v-model="raw"
                placeholder="粘贴二维码中的 JSON 内容"
              ></textarea></label
            ><button :disabled="busy" style="margin-top: 12px">验证内容</button>
          </form>
        </details>
        <p class="meta" style="margin-top: 20px">
          识别二维码不会自动核销。摄像头不可用时仍可上传图片。
        </p>
      </div>
      <div class="panel">
        <h2>核销详情</h2>
        <p v-if="error" class="alert" role="alert">{{ error }}</p>
        <p v-if="notice" class="success" role="status">{{ notice }}</p>
        <p v-if="busy" role="status">正在核对或等待钱包操作…</p>
        <p v-if="!row && !busy" class="muted">
          识别后展示链上活动、券归属和核销状态。
        </p>
        <template v-if="row"
          ><dl class="detail-list">
            <dt>活动</dt>
            <dd>{{ row.campaign.name }}（#{{ row.campaign.id }}）</dd>
            <dt>优惠券</dt>
            <dd>#{{ row.coupon.id }}</dd>
            <dt>面额</dt>
            <dd>¥{{ money(row.campaign.faceValue) }}</dd>
            <dt>持券钱包</dt>
            <dd>{{ row.coupon.owner }}</dd>
            <dt>所属商家</dt>
            <dd>{{ row.campaign.merchant }}</dd>
            <dt>到期时间</dt>
            <dd>{{ date(row.campaign.expiresAt) }}</dd>
            <dt>商家状态</dt>
            <dd>{{ row.active ? '已授权' : '已停用' }}</dd>
            <dt>核销状态</dt>
            <dd>{{ row.coupon.redeemed ? '已核销' : '未核销' }}</dd>
            <template v-if="row.coupon.redeemed"
              ><dt>核销时间</dt>
              <dd>{{ date(row.coupon.redeemedAt) }}</dd>
              <dt>核销商家</dt>
              <dd>{{ row.coupon.redeemedBy }}</dd></template
            >
            <dt v-if="payload">授权截止</dt>
            <dd v-if="payload">
              {{ date(BigInt(payload.deadline))
              }}<span v-if="valid && remaining > 0" class="muted">
                （剩余 {{ remaining }} 秒）</span
              >
            </dd>
          </dl>
          <button
            class="primary"
            :disabled="
              busy ||
              !valid ||
              client.state.uncertain ||
              !client.state.supported
            "
            @click="redeem"
          >
            确认核销</button
          ><button
            :disabled="busy"
            style="margin-left: 10px"
            @click="inspect()"
          >
            重新验证
          </button></template
        >
      </div>
    </div>
  </section>
</template>
