<script setup lang="ts">
interface AllocationRow {
  enabled?: boolean
  index: number
  intimacy: number | string
  level: number | string
  name: string
  rank: number | string
  roomId: number
  today: number | string
  value: number
}

withDefaults(defineProps<{
  caption: string
  enabledClass?: string
  enabledNamePrefix?: string
  inputClass: string
  inputNamePrefix: string
  rows: AllocationRow[]
  showEnabled?: boolean
  showIndex?: boolean
  tableClass: string
  taskLabel: string
  valueLabel: string
}>(), {
  showIndex: true,
})

const emit = defineEmits<{
  enabledChange: [row: AllocationRow, value: boolean]
  valueChange: [row: AllocationRow, value: number]
}>()
</script>

<template>
  <table class="table table-fixed" :class="tableClass" role="table">
    <caption class="sr-only">
      {{ caption }}
    </caption>
    <colgroup>
      <col v-if="showEnabled" style="width:50px">
      <col v-if="showIndex" style="width:50px">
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
        <th v-if="showEnabled" class="control-head" scope="col" role="columnheader">
          参与
        </th>
        <th v-if="showIndex" class="index-head" scope="col" role="columnheader">
          序号
        </th>
        <th scope="col" role="columnheader">
          主播名称
        </th>
        <th class="num-head" scope="col" role="columnheader">
          房间号
        </th>
        <th class="num-head" scope="col" role="columnheader">
          等级
        </th>
        <th class="num-head" scope="col" role="columnheader">
          排名
        </th>
        <th class="num-head" scope="col" role="columnheader">
          今日亲密度
        </th>
        <th class="num-head" scope="col" role="columnheader">
          亲密度
        </th>
        <th class="control-head" scope="col" role="columnheader">
          {{ valueLabel }}
        </th>
      </tr>
    </thead>
    <tbody role="rowgroup">
      <tr v-for="row in rows" :key="row.roomId" role="row">
        <td v-if="showEnabled" class="control-cell" data-label="参与" role="cell">
          <input
            :checked="row.enabled"
            :class="enabledClass"
            type="checkbox"
            :name="`${enabledNamePrefix}-${row.roomId}`"
            :data-room-id="row.roomId"
            :aria-label="`参与${taskLabel}任务：${row.name}，房间 ${row.roomId}`"
            @change="emit('enabledChange', row, ($event.target as HTMLInputElement).checked)"
          >
        </td>
        <td v-if="showIndex" class="index-cell" data-label="序号" role="cell">
          {{ row.index }}
        </td>
        <th class="text-cell" scope="row" role="rowheader" data-label="主播名称" :title="row.name">
          <a
            class="room-link"
            :href="`https://www.douyu.com/${row.roomId}`"
            target="_blank"
            rel="noopener noreferrer"
          >{{ row.name }}</a>
        </th>
        <td class="num-cell" data-label="房间号" role="cell">
          {{ row.roomId }}
        </td>
        <td class="num-cell" data-label="等级" role="cell">
          {{ row.level }}
        </td>
        <td class="num-cell" data-label="排名" role="cell">
          {{ row.rank }}
        </td>
        <td class="num-cell" data-label="今日亲密度" role="cell">
          {{ row.today }}
        </td>
        <td class="num-cell" data-label="亲密度" role="cell">
          {{ row.intimacy }}
        </td>
        <td class="control-cell" :data-label="valueLabel" role="cell">
          <input
            :value="row.value"
            :class="inputClass"
            type="number"
            :name="`${inputNamePrefix}-${row.roomId}`"
            :data-room-id="row.roomId"
            :data-level="row.level"
            min="0"
            step="1"
            inputmode="numeric"
            :aria-label="`${taskLabel}${valueLabel}：${row.name}，房间 ${row.roomId}`"
            @input="emit('valueChange', row, Number(($event.target as HTMLInputElement).value))"
          >
        </td>
      </tr>
    </tbody>
  </table>
</template>
