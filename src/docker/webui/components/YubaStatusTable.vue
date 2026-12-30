<script setup lang="ts">
interface YubaStatusRow {
  error?: string
  expText: string
  groupId: number | string
  groupLevel: number | string
  groupName: string
  index: number
  rank: number | string
  signed: boolean
}

defineProps<{
  caption: string
  rows: YubaStatusRow[]
}>()
</script>

<template>
  <table class="table table-fixed yuba-status-table" role="table">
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
    </colgroup>
    <thead role="rowgroup">
      <tr role="row">
        <th class="index-head" scope="col" role="columnheader">
          序号
        </th>
        <th scope="col" role="columnheader">
          鱼吧名称
        </th>
        <th class="num-head" scope="col" role="columnheader">
          鱼吧ID
        </th>
        <th class="num-head" scope="col" role="columnheader">
          等级
        </th>
        <th class="num-head" scope="col" role="columnheader">
          排名
        </th>
        <th class="num-head" scope="col" role="columnheader">
          经验值
        </th>
        <th class="control-head" scope="col" role="columnheader">
          签到状态
        </th>
      </tr>
    </thead>
    <tbody role="rowgroup">
      <tr v-for="row in rows" :key="`${row.groupId}-${row.index}`" role="row">
        <td class="index-cell" data-label="序号" role="cell">
          {{ row.index }}
        </td>
        <th class="text-cell" scope="row" role="rowheader" data-label="鱼吧名称">
          {{ row.groupName }}
        </th>
        <td class="num-cell" data-label="鱼吧ID" role="cell">
          {{ row.groupId }}
        </td>
        <td class="num-cell" data-label="等级" role="cell">
          {{ row.groupLevel }}
        </td>
        <td class="num-cell" data-label="排名" role="cell">
          {{ row.rank }}
        </td>
        <td class="num-cell" data-label="经验值" role="cell">
          {{ row.expText }}
        </td>
        <td class="status-cell" data-label="签到状态" role="cell">
          <template v-if="row.error">
            <span class="pill warn">获取失败</span>
            <div class="helper error-cell" style="margin-top:6px">
              {{ row.error }}
            </div>
          </template>
          <span v-else class="pill" :class="row.signed ? 'ok' : 'off'">{{ row.signed ? '已签到' : '未签到' }}</span>
        </td>
      </tr>
    </tbody>
  </table>
</template>
