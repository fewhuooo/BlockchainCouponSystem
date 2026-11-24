<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { client } from '../contracts';
import Shell from '../../../../shared/frontend/Shell.vue';
import History from '../../../../shared/frontend/History.vue';
import CouponBrowser from '../components/CouponBrowser.vue';
const page = ref(location.hash.slice(1) || 'campaigns');
const navigate = () => {
  page.value = location.hash.slice(1) || 'campaigns';
};
window.addEventListener('hashchange', navigate);
onBeforeUnmount(() => window.removeEventListener('hashchange', navigate));
</script>
<template>
  <Shell :client="client"
    ><template #navigation
      ><nav aria-label="用户功能">
        <a href="#campaigns" :class="{ active: page === 'campaigns' }"
          >领券广场</a
        ><a href="#coupons" :class="{ active: page === 'coupons' }"
          >我的优惠券</a
        ><a href="#history" :class="{ active: page === 'history' }"
          >领取与使用记录</a
        >
      </nav></template
    ><History
      v-if="page === 'history'"
      :client="client"
      mode="user" /><CouponBrowser
      v-else
      :key="page"
      :personal="page === 'coupons'"
  /></Shell>
</template>
