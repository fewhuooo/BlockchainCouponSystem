<script setup lang="ts">
import { chainId, deployment } from "@/contracts";
</script>

<template>
  <main>
    <header><p class="brand">电子优惠券 · 商家端</p></header>
    <h1>管理活动与优惠券核销</h1>
    <p class="intro">发行固定面额的优惠券，验证用户出示的二维码，并记录核销结果。</p>
    <section class="modules" aria-label="商家功能">
      <article><h2>优惠券活动</h2><p>创建活动，查看发行量和领取情况。</p></article>
      <article><h2>验证与核销</h2><p>识别用户二维码，查询归属并确认使用状态。</p></article>
      <article><h2>核销记录</h2><p>查看已完成的核销与对应交易记录。</p></article>
    </section>
    <section class="status" aria-label="开发状态">
      <h2>功能开发中</h2>
      <p>当前为项目基础页面，活动发行与核销功能将在后续接入。</p>
      <p v-if="deployment">已载入合约配置：{{ deployment.address }}</p>
      <p v-else>尚未生成合约部署配置。</p>
      <small>本地测试网络 {{ chainId }}。配置状态不代表实时链上连接。</small>
    </section>
    <footer>以太坊电子优惠券系统</footer>
  </main>
</template>
