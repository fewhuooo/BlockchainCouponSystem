<script setup lang="ts">
import { client } from '../contracts';
import Shell from '../../../../shared/frontend/Shell.vue';
import Merchants from '../components/Merchants.vue';
</script>
<template>
  <Shell :client="client" admin>
    <template #navigation><nav aria-label="管理员功能"><a href="#merchants" class="active">商家管理</a></nav></template>
    <Merchants />
  </Shell>
</template>
