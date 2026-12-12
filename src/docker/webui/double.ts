import type { DoubleCardConfig, DoubleCardGiftScope, Fans, FanStatus } from '../../core/types'
import { computed, ref } from 'vue'
import { DEFAULT_DOUBLE_CARD_ALLOCATION_MODE, DEFAULT_DOUBLE_CARD_CAP_FILTER_ENABLED, DEFAULT_DOUBLE_CARD_CRON, DEFAULT_DOUBLE_CARD_GIFT_SCOPE } from '../../core/task-defaults'
import type { AllocationFanRow, DoubleCardAllocationTaskModel } from './allocation-task'
import { buildAllocationFanRows, buildDoubleAllocationConfig, buildParticipatingRoomIds, doubleAllocationModeToModel, formatRatioPercent, getDoubleAllocationValueLabel } from './allocation-task'
import { useCronPreview } from './composables/use-cron-preview'
import { createFansBackedTaskPageState } from './fans-backed-task-page'
import { createOverviewTaskCard, disableEnabledTask, refreshTaskSurface, saveEnabledTask, toggleEnabledTask, triggerFansBackedTask } from './task-page-actions'
import { createDisabledAllocationTaskConfig, createFanListEmptyText, createTaskConfigAccessor, hasFanTaskTableRows, isScheduledTaskReady, isTaskEnabled } from './task-shared'
import { showToast } from './toast'
import type { CookieSourceConfig, TaskRunStatus } from './task-shared'

interface DoubleOverview {
  doubleCardConfigured?: boolean
  doubleCardRooms?: number
  status?: {
    doubleCard?: TaskRunStatus
  }
}

interface RawDoubleConfig extends CookieSourceConfig {
  doubleCard?: DoubleCardConfig
}

type DoubleFan = Fans & Partial<Pick<FanStatus, 'doubleActive'>>

interface DoubleFanRow extends AllocationFanRow {
  doubleActive?: boolean
  enabled: boolean
}

const taskPage = createFansBackedTaskPageState<DoubleOverview, RawDoubleConfig, DoubleFan>()
const { fans, fansListError, fansListLoaded, managedConfig, managedLoading, overview, rawConfig } = taskPage
const doubleEnabled = ref(false)
const doubleCron = ref(DEFAULT_DOUBLE_CARD_CRON)
const doubleModel = ref<DoubleCardAllocationTaskModel>(doubleAllocationModeToModel(DEFAULT_DOUBLE_CARD_ALLOCATION_MODE, DEFAULT_DOUBLE_CARD_ALLOCATION_MODE))
const doubleGiftScope = ref<DoubleCardGiftScope>(DEFAULT_DOUBLE_CARD_GIFT_SCOPE)
const doubleCapFilterEnabled = ref(DEFAULT_DOUBLE_CARD_CAP_FILTER_ENABLED)
const doubleProbeExcludeRoomIds = ref('')
const fanRows = ref<DoubleFanRow[]>([])
const { cronPreviewText: doubleCronPreviewText, ensureCronPreview, loadCronPreview: loadDoubleCronPreview } = useCronPreview(() => doubleCron.value)

const DOUBLE_CONFIG_FALLBACK: DoubleCardConfig = {
  enabled: true,
  cron: DEFAULT_DOUBLE_CARD_CRON,
  giftScope: DEFAULT_DOUBLE_CARD_GIFT_SCOPE,
  participatingRoomIds: [],
  capFilterEnabled: DEFAULT_DOUBLE_CARD_CAP_FILTER_ENABLED,
  wsProbeExcludeRoomIds: [],
  allocationMode: DEFAULT_DOUBLE_CARD_ALLOCATION_MODE,
  roomAllocations: {},
}

export function normalizeModel(mode: unknown): DoubleCardAllocationTaskModel {
  return doubleAllocationModeToModel(mode, DEFAULT_DOUBLE_CARD_ALLOCATION_MODE)
}

function normalizeGiftScope(scope: unknown): DoubleCardGiftScope {
  return scope === 'limitedTime' ? 'limitedTime' : DEFAULT_DOUBLE_CARD_GIFT_SCOPE
}

const getDoubleConfig = createTaskConfigAccessor<DoubleCardConfig, RawDoubleConfig>({
  configKey: 'doubleCard',
  fallback: DOUBLE_CONFIG_FALLBACK,
  getManagedConfig: () => managedConfig.value,
  getRawConfig: () => rawConfig.value,
})

function buildFanRows(nextFans: DoubleFan[], config: DoubleCardConfig): DoubleFanRow[] {
  const model = normalizeModel(config.allocationMode)
  const participatingRoomIds = new Set(config.participatingRoomIds)
  return buildAllocationFanRows(nextFans, {
    // 按权重与倍率复用按权重的行读取：保存的仍是用户填写的权重
    model: model === 3 ? 1 : model,
    roomAllocations: config.roomAllocations,
    defaultValue: () => 1,
    extra: fan => ({
      doubleActive: typeof fan.doubleActive === 'boolean' ? fan.doubleActive : undefined,
      enabled: participatingRoomIds.has(fan.roomId),
    }),
  })
}

function applyDoubleConfig(config: DoubleCardConfig): void {
  doubleEnabled.value = isTaskEnabled(config)
  doubleCron.value = config.cron || DEFAULT_DOUBLE_CARD_CRON
  doubleModel.value = normalizeModel(config.allocationMode)
  doubleGiftScope.value = normalizeGiftScope(config.giftScope)
  doubleCapFilterEnabled.value = config.capFilterEnabled !== false
  doubleProbeExcludeRoomIds.value = (config.wsProbeExcludeRoomIds || []).join(', ')
  fanRows.value = buildFanRows(fans.value, config)
  void ensureCronPreview()
}

function applyResourceState(): void {
  taskPage.syncResourceState()
  applyDoubleConfig(getDoubleConfig())
}

function buildDoublePayload(excludeRoomIds: number[]): DoubleCardConfig {
  return {
    enabled: true,
    cron: doubleCron.value.trim(),
    giftScope: doubleGiftScope.value,
    participatingRoomIds: buildParticipatingRoomIds(fanRows.value),
    capFilterEnabled: doubleCapFilterEnabled.value,
    wsProbeExcludeRoomIds: excludeRoomIds,
    ...buildDoubleAllocationConfig(fanRows.value, doubleModel.value),
  }
}

/** 逗号/空格/分号/换行分隔的房间号；有非法 token 时返回 null。 */
export function parseProbeExcludeRoomIds(text: string): number[] | null {
  const tokens = text.split(/[\s,;，；、]+/).filter(Boolean)
  const roomIds: number[] = []
  for (const token of tokens) {
    const roomId = Number(token)
    if (!Number.isInteger(roomId) || roomId <= 0) {
      return null
    }
    roomIds.push(roomId)
  }
  return Array.from(new Set(roomIds))
}

function formatDoubleRoomCount(currentOverview: DoubleOverview | null, rows: DoubleFanRow[]): string {
  if (!rows.length) {
    return String(currentOverview?.doubleCardRooms ?? 0)
  }
  const selectedRooms = rows.filter(row => row.enabled).length
  return `${selectedRooms}/${rows.length}`
}

async function refreshDoubleSurfaces(): Promise<void> {
  await refreshTaskSurface('double-card')
}

async function saveDoubleConfig(options?: { revertCheckboxOnError?: boolean }): Promise<void> {
  doubleEnabled.value = true
  const excludeRoomIds = parseProbeExcludeRoomIds(doubleProbeExcludeRoomIds.value)
  if (excludeRoomIds === null) {
    showToast('WS 探测排除房间格式无效：请填写正整数房间号，用逗号/空格/分号/换行分隔', false)
    return
  }
  const nextConfig = buildDoublePayload(excludeRoomIds)
  if (nextConfig.allocationMode === 'weighted' || nextConfig.allocationMode === 'weighted_multiplier') {
    const participatingRoomIds = nextConfig.participatingRoomIds.map(String)
    const totalWeight = participatingRoomIds.reduce((sum, roomId) => sum + Number(nextConfig.roomAllocations[roomId]?.weight || 0), 0)
    if (participatingRoomIds.length > 0 && totalWeight <= 0) {
      showToast('按权重模式至少需要一个已勾选房间填写大于 0 的权重值', false)
      return
    }
  }

  await saveEnabledTask({
    payload: { doubleCard: nextConfig },
    successMessage: '双倍任务已保存并启用',
    failurePrefix: '保存并启用双倍任务失败：',
    enabled: doubleEnabled,
    revertCheckboxOnError: options?.revertCheckboxOnError,
    refresh: refreshDoubleSurfaces,
  })
}

async function disableDoubleConfig(): Promise<void> {
  const currentConfig = getDoubleConfig()
  await disableEnabledTask({
    payload: {
      doubleCard: {
        ...createDisabledAllocationTaskConfig(currentConfig),
        giftScope: normalizeGiftScope(currentConfig.giftScope),
        participatingRoomIds: currentConfig.participatingRoomIds,
        capFilterEnabled: currentConfig.capFilterEnabled !== false,
        wsProbeExcludeRoomIds: currentConfig.wsProbeExcludeRoomIds || [],
      },
    },
    successMessage: '双倍任务已停用',
    failurePrefix: '停用双倍任务失败：',
    restoreEnabled: () => {
      doubleEnabled.value = true
    },
    refresh: refreshDoubleSurfaces,
  })
}

async function triggerDoubleTask(): Promise<void> {
  await triggerFansBackedTask('doubleCard', applyResourceState)
}

export function useDoubleTaskPage() {
  const doubleTaskCard = computed(() => {
    const currentOverview = overview.value
    const configured = Boolean(currentOverview?.doubleCardConfigured)
    const status = currentOverview?.status?.doubleCard || {}
    return createOverviewTaskCard({
      overviewReady: Boolean(currentOverview) && Boolean(rawConfig.value),
      pendingThirdLabel: '房间数',
      configured,
      ready: isScheduledTaskReady('doubleCard', rawConfig.value, currentOverview?.doubleCardRooms),
      status,
      thirdCell: { label: '房间数', value: configured ? formatDoubleRoomCount(currentOverview, fanRows.value) : '0' },
    })
  })

  const doubleEmptyText = computed(() => {
    return createFanListEmptyText({
      rawConfig: rawConfig.value,
      managedLoading: managedLoading.value,
      rowCount: fanRows.value.length,
      fansListError: fansListError.value,
      fansListLoaded: fansListLoaded.value,
      emptyMissingCredentialText: '保存 Cookie 后再同步粉丝牌，这里才会出现房间列表。',
    })
  })

  const showDoubleTable = computed(() => hasFanTaskTableRows(rawConfig.value, fanRows.value.length))
  const doubleValueLabel = computed(() => getDoubleAllocationValueLabel(doubleModel.value))
  const showDoubleRatioTools = computed(() => doubleModel.value !== 2)
  const doubleModeHelp = computed(() => {
    if (managedLoading.value && !fanRows.value.length) {
      return '正在同步双倍任务配置。'
    }
    const modeText = doubleModel.value === 2
      ? '按固定数量时只送配置的数量；超出今日上限的部分直接丢弃，不转给其他房间。'
      : doubleModel.value === 3
        ? '按权重与倍率模式会把你填写的权重乘以房间当前的亲密度获取倍率（fab/100），再按结果分配；超出今日上限的部分继续按有效权重转给还有容量的房间。'
        : '按权重模式只使用你填写的权重；超出今日上限的部分继续按权重转给还有容量的房间。'
    return doubleCapFilterEnabled.value
      ? `${modeText}达到上限的房间本轮不送；剩余容量不足时会按当前模式裁剪，避免浪费。`
      : `${modeText}已关闭真实上限分配，本次按原有逻辑分配。`
  })

  const doubleRatioPreview = computed(() => {
    if (managedLoading.value && !fanRows.value.length) {
      return '同步完成后，这里会显示当前权重预览。'
    }
    if (!fanRows.value.length) {
      if (fansListError.value) {
        return '粉丝牌列表加载失败，刷新成功后会显示当前权重预览。'
      }
      return fansListLoaded.value ? '当前没有可用于预览的粉丝牌房间。' : '粉丝牌列表加载后，这里会显示当前权重预览。'
    }
    if (doubleModel.value === 2) {
      return '固定数量模式保留现有行为。如果你想平均分配，切回“按权重”或“按权重与倍率”后点击“平均权重”即可。'
    }

    const enabledEntries = fanRows.value.filter(row => row.enabled)
    if (!enabledEntries.length) {
      return '当前还没有勾选参与双倍的房间。'
    }

    const positiveEntries = enabledEntries.filter(row => row.value > 0)
    if (!positiveEntries.length) {
      return '当前已勾选房间的权重值全是 0。至少给一个已勾选房间填写大于 0 的权重值。'
    }

    const totalWeight = positiveEntries.reduce((sum, row) => sum + row.value, 0)
    const ratioText = positiveEntries.map(row => `${row.name}(${row.value})`).join(' / ')
    const percentText = positiveEntries.map(row => `${row.name} ${formatRatioPercent((row.value / totalWeight) * 100)}`).join(' / ')
    const multiplierNote = doubleModel.value === 3 ? '\n实际分配还会乘以每个房间当前的亲密度获取倍率。' : ''
    return `当前权重：${ratioText}\n折算占比：${percentText}${multiplierNote}`
  })

  function handleDoubleToggle(): void {
    toggleEnabledTask(doubleEnabled, saveDoubleConfig, disableDoubleConfig)
  }

  function applyDoubleRatioPreset(preset: 'equal' | 'level'): void {
    if (doubleModel.value === 2) {
      showToast('当前不是按权重模式', false)
      return
    }

    let updated = 0
    for (const row of fanRows.value) {
      if (!row.enabled) {
        continue
      }
      if (preset === 'level') {
        const level = Number(row.level)
        row.value = Number.isFinite(level) ? Math.max(level, 1) : 1
      } else {
        row.value = 1
      }
      updated += 1
    }

    if (updated === 0) {
      showToast('请先勾选参与双倍的房间', false)
      return
    }

    showToast(preset === 'level' ? '已按粉丝牌等级填入权重值' : '已将参与房间全部设为 1', true)
  }

  taskPage.watchResourceState(applyResourceState)

  return {
    applyDoubleRatioPreset,
    doubleCapFilterEnabled,
    doubleCron,
    doubleCronPreviewText,
    doubleEmptyText,
    doubleEnabled,
    doubleFanRows: fanRows,
    doubleGiftScope,
    doubleModeHelp,
    doubleProbeExcludeRoomIds,
    doubleModel,
    doubleRatioPreview,
    doubleTaskCard,
    doubleValueLabel,
    handleDoubleToggle,
    loadDoubleCronPreview,
    saveDoubleConfig,
    showDoubleRatioTools,
    showDoubleTable,
    triggerDoubleTask,
  }
}
