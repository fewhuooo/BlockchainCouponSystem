<script setup lang="ts">
import { chainId, deployment } from "@/contracts";
</script>

<template>
  <main>
    <header><p class="brand">电子优惠券 · 用户端</p></header>
    <h1>领取与管理你的优惠券</h1>
    <p class="intro">浏览商家活动，领取优惠券，并在使用时向商家出示二维码。</p>
    <section class="modules" aria-label="用户功能">
      <article><h2>优惠券活动</h2><p>查看活动面额和剩余数量，选择领取。</p></article>
      <article><h2>我的优惠券</h2><p>查看已领取的优惠券，出示使用二维码。</p></article>
      <article><h2>使用记录</h2><p>查看领取记录与商家核销结果。</p></article>
    </section>
    <section class="status" aria-label="开发状态">
      <h2>功能开发中</h2>
      <p>当前为项目基础页面，领取与二维码功能将在后续接入。</p>
      <p v-if="deployment">已载入合约配置：{{ deployment.address }}</p>
      <p v-else>尚未生成合约部署配置。</p>
      <small>本地测试网络 {{ chainId }}。配置状态不代表实时链上连接。</small>
    </section>
    <footer>以太坊电子优惠券系统</footer>
  </main>
</template>
