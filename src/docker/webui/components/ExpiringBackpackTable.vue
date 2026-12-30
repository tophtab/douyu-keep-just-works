<script setup lang="ts">
import type { BackpackDisplayRow } from '../backpack-display'

defineProps<{
  caption: string
  rows: BackpackDisplayRow[]
}>()
</script>

<template>
  <table class="table table-fixed backpack-table" role="table">
    <caption class="sr-only">
      {{ caption }}
    </caption>
    <colgroup>
      <col style="width:50px">
      <col style="width:100px">
      <col style="width:100px">
      <col style="width:100px">
      <col style="width:100px">
      <col style="width:100px">
      <col style="width:100px">
      <col style="width:100px">
    </colgroup>
    <thead role="rowgroup">
      <tr role="row">
        <th class="index-head" scope="col" role="columnheader">
          序号
        </th>
        <th scope="col" role="columnheader">
          礼物
        </th>
        <th class="num-head" scope="col" role="columnheader">
          ID
        </th>
        <th class="num-head" scope="col" role="columnheader">
          数量
        </th>
        <th class="num-head" scope="col" role="columnheader">
          亲密度
        </th>
        <th class="date-head" scope="col" role="columnheader">
          过期时间
        </th>
        <th class="num-head" scope="col" role="columnheader">
          剩余
        </th>
        <th class="control-head" scope="col" role="columnheader">
          临期
        </th>
      </tr>
    </thead>
    <tbody role="rowgroup">
      <tr v-for="row in rows" :key="`${row.giftId}-${row.index}`" role="row">
        <td class="index-cell" data-label="序号" role="cell">
          {{ row.index }}
        </td>
        <th class="text-cell" scope="row" role="rowheader" data-label="礼物" :title="row.name">
          {{ row.name }}
        </th>
        <td class="num-cell" data-label="ID" role="cell">
          {{ row.giftId }}
        </td>
        <td class="num-cell" data-label="数量" role="cell">
          {{ row.count }}
        </td>
        <td class="num-cell" data-label="亲密度" role="cell">
          {{ row.intimacy }}
        </td>
        <td class="date-cell" data-label="过期时间" role="cell">
          {{ row.expireText }}
        </td>
        <td class="num-cell" data-label="剩余" role="cell">
          {{ row.remainingText }}
        </td>
        <td class="status-cell control-cell" data-label="临期" role="cell">
          <span class="pill" :class="row.inThreshold ? 'warn' : 'off'">{{ row.inThreshold ? '是' : '否' }}</span>
        </td>
      </tr>
    </tbody>
  </table>
</template>
