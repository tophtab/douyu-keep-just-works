<script setup lang="ts">
interface FansStatusRow {
  doubleKind?: string
  doubleLabel?: string
  index: number
  intimacy: number | string
  level: number | string
  name: string
  rank: number | string
  roomId: number
  today: number | string
}

defineProps<{
  caption: string
  rows: FansStatusRow[]
  showDoubleStatus?: boolean
}>()
</script>

<template>
  <table class="table table-fixed fans-status-table" role="table">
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
      <col v-if="showDoubleStatus" style="width:100px">
    </colgroup>
    <thead role="rowgroup">
      <tr role="row">
        <th scope="col" role="columnheader" class="index-head">
          序号
        </th>
        <th scope="col" role="columnheader">
          主播名称
        </th>
        <th scope="col" role="columnheader" class="num-head">
          房间号
        </th>
        <th scope="col" role="columnheader" class="num-head">
          等级
        </th>
        <th scope="col" role="columnheader" class="num-head">
          排名
        </th>
        <th scope="col" role="columnheader" class="num-head">
          今日亲密度
        </th>
        <th scope="col" role="columnheader" class="num-head">
          亲密度
        </th>
        <th v-if="showDoubleStatus" scope="col" role="columnheader" class="control-head">
          双倍状态
        </th>
      </tr>
    </thead>
    <tbody role="rowgroup">
      <tr v-for="row in rows" :key="row.roomId" role="row">
        <td data-label="序号" class="index-cell" role="cell">
          {{ row.index }}
        </td>
        <th scope="row" role="rowheader" data-label="主播名称" class="text-cell" :title="row.name">
          <a
            class="room-link"
            :href="`https://www.douyu.com/${row.roomId}`"
            target="_blank"
            rel="noopener noreferrer"
          >{{ row.name }}</a>
        </th>
        <td data-label="房间号" class="num-cell" role="cell">
          {{ row.roomId }}
        </td>
        <td data-label="等级" class="num-cell" role="cell">
          {{ row.level }}
        </td>
        <td data-label="排名" class="num-cell" role="cell">
          {{ row.rank }}
        </td>
        <td data-label="今日亲密度" class="num-cell" role="cell">
          {{ row.today }}
        </td>
        <td data-label="亲密度" class="num-cell" role="cell">
          {{ row.intimacy }}
        </td>
        <td v-if="showDoubleStatus" data-label="双倍状态" class="status-cell" role="cell">
          <span class="pill" :class="row.doubleKind">{{ row.doubleLabel }}</span>
        </td>
      </tr>
    </tbody>
  </table>
</template>
