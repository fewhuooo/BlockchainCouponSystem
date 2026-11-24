<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { client } from '../contracts';
import Shell from '../../../../shared/frontend/Shell.vue';
import History from '../../../../shared/frontend/History.vue';
import Campaigns from '../components/Campaigns.vue';
import Redeem from '../components/Redeem.vue';
const page = ref(location.hash.slice(1) || 'campaigns');
const navigate = () => {
  page.value = location.hash.slice(1) || 'campaigns';
};
window.addEventListener('hashchange', navigate);
onBeforeUnmount(() => window.removeEventListener('hashchange', navigate));
</script>
<template>
  <Shell :client="client" merchant
    ><template #navigation
      ><nav aria-label="商家功能">
        <a href="#campaigns" :class="{ active: page === 'campaigns' }"
          >我的活动</a
        ><a href="#create" :class="{ active: page === 'create' }">创建活动</a
        ><a href="#redeem" :class="{ active: page === 'redeem' }">验证与核销</a
        ><a href="#history" :class="{ active: page === 'history' }">核销记录</a
        >
      </nav></template
    ><Redeem
      v-if="page === 'redeem'" /><History
      v-else-if="page === 'history'"
      :client="client"
      mode="merchant" /><Campaigns
      v-else
      :key="page"
      :create="page === 'create'"
  /></Shell>
</template>
