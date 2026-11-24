<script setup lang="ts">
import { onMounted, ref, shallowRef, watch } from 'vue';
import { client } from '../contracts';
import { MerchantDirectory } from '../../../../shared/frontend/lists';
import { address } from '../../../../shared/frontend/protocol';
import { usePage } from '../../../../shared/frontend/usePage';
const { run, busy, error, notice, cancel, token } = usePage(client);
const directory = shallowRef<MerchantDirectory>();
const version = ref(0);
const target = ref('');
const targetStatus = ref<boolean>();
async function load() {
  if (!client.state.admin) return;
  await run(async (guard) => {
    await client.refreshRoles();
    guard();
    if (!client.state.admin) throw new Error('当前钱包没有管理员权限。');
    if (!directory.value)
      directory.value = new MerchantDirectory(client, token());
    await directory.value.load(() => {
      guard();
      version.value++;
    });
    guard();
    version.value++;
  });
}
async function checkTarget() {
  targetStatus.value = undefined;
  await run(async (guard) => {
    await client.assertInstance();
    const current = target.value;
    const active = await client.contract.isMerchant(address(current));
    guard();
    if (current === target.value) targetStatus.value = active;
  });
}
async function setStatus(raw: string, active: boolean) {
  await run(async (guard) => {
    const merchant = address(raw);
    const admin = client.state.account;
    const result = await client.transact(
      'setMerchantStatus',
      [merchant, active],
      'MerchantStatusChanged',
      async () => {
        if (address(await client.contract.admin()) !== admin)
          throw new Error('当前钱包没有管理员权限。');
        if (!active && !(await client.contract.isMerchant(merchant)))
          throw new Error('该地址当前已停用，无需重复提交。');
        if (active && (await client.provider.getCode(merchant)) !== '0x')
          throw new Error('不能授权带有合约代码或委托的钱包。');
      },
      (args) =>
        String(args.merchant).toLowerCase() === merchant.toLowerCase() &&
        args.active === active,
      guard,
    );
    guard();
    notice.value = result.changed
      ? active
        ? '授权状态已确认。'
        : '停用状态已确认。'
      : '当前已是目标状态，未产生新的状态变更。';
    targetStatus.value = undefined;
    if (directory.value) {
      await directory.value.load(() => {
        guard();
        version.value++;
      });
      guard();
      version.value++;
    }
  });
}
watch(target, () => {
  targetStatus.value = undefined;
});
watch(
  () => [client.state.admin, client.state.revision],
  () => {
    cancel();
    directory.value = undefined;
    targetStatus.value = undefined;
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
        <h1>商家管理</h1>
        <p>
          管理员授权商家发行与核销。停用不删除历史数据，恢复不延长活动有效期。
        </p>
      </div>
      <button :disabled="busy || !client.state.admin" @click="load()">
        刷新目录
      </button>
    </div>
    <p v-if="!client.state.admin" class="empty">
      请连接部署合约的管理员钱包。此页面仅管理员可操作。
    </p>
    <template v-else
      ><p v-if="error" class="alert" role="alert">
        {{ error }} <button :disabled="busy" @click="load()">恢复扫描</button>
      </p>
      <p v-if="notice" class="success" role="status">{{ notice }}</p>
      <form class="panel merchant-lookup" @submit.prevent="checkTarget">
        <div class="merchant-lookup-row">
          <label
            >商家钱包地址<input
              v-model="target"
              required
              placeholder="0x…" /></label
          ><button :disabled="busy">查询状态</button>
        </div>
        <div v-if="targetStatus !== undefined" class="merchant-action-bar">
          <span class="badge" :class="{ good: targetStatus }">{{
            targetStatus ? '已授权' : '未授权 / 已停用'
          }}</span>
          <div class="merchant-action-buttons">
            <button
              type="button"
              :class="{ primary: !targetStatus }"
              :disabled="
                busy || client.state.uncertain || !client.state.supported
              "
              @click="setStatus(target, true)"
            >
              授权 / 恢复</button
            ><button
              type="button"
              :disabled="
                busy ||
                !targetStatus ||
                client.state.uncertain ||
                !client.state.supported
              "
              @click="setStatus(target, false)"
            >
              停用
            </button>
          </div>
        </div>
      </form>
      <p class="status-line" role="status">
        {{
          directory?.complete
            ? `已完整扫描至区块 ${directory.upper}`
            : `扫描中或尚未完成，列表尚不完整${directory && directory.scannedTo !== null ? `；已扫描至区块 ${directory.scannedTo}` : ''}`
        }}
      </p>
      <p v-if="directory?.cacheWarning" class="muted">
        {{ directory.cacheWarning }}
      </p>
      <div v-if="directory?.rows.length" class="table-wrap">
        <table class="compact-table">
          <thead>
            <tr>
              <th>商家钱包</th>
              <th>授权状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in directory?.rows" :key="row.address">
              <td><code class="hash">{{ row.address }}</code></td>
              <td>
                <span class="badge" :class="{ good: row.active }">{{
                  row.active ? '已授权' : '已停用'
                }}</span>
              </td>
              <td>
                <button
                  :disabled="
                    busy || client.state.uncertain || !client.state.supported
                  "
                  @click="setStatus(row.address, !row.active)"
                >
                  {{ row.active ? '停用商家' : '恢复授权' }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="directory?.complete && !directory.rows.length" class="empty">
        暂无历史商家。输入钱包地址，授权第一位商家。
      </p>
    </template>
  </section>
</template>
