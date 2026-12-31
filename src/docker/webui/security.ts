import { computed, nextTick, onMounted, ref } from 'vue'
import { requestJson } from './request'
import {
  createShanghaiDateTimeFormat,
  formatWithShanghaiFallback,
  parseValidDate,
} from './shanghai-formatter'
import { showToast } from './toast'

export interface PasswordInfo {
  source: 'file' | 'env' | 'default'
  updatedAt?: string
  hint?: string
}

const SOURCE_LABELS: Record<PasswordInfo['source'], string> = {
  file: '非初始密码',
  env: '环境变量密码',
  default: '初始密码',
}

const PASSWORD_TIME_FORMATTER = createShanghaiDateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})

export function formatPasswordTime(value?: string): string {
  if (!value) {
    return '—'
  }
  const date = parseValidDate(value)
  if (!date) {
    return value
  }
  return formatWithShanghaiFallback(
    PASSWORD_TIME_FORMATTER,
    date,
    (formatter, target) => formatter.format(target),
    ({ year, month, day, hour, minute, second }) => `${year}-${month}-${day} ${hour}:${minute}:${second}`,
  )
}

function passwordStrength(password: string): { level: 'weak' | 'medium' | 'strong', text: string } {
  if (!password) {
    return { level: 'weak', text: '' }
  }
  let score = 0
  if (password.length >= 8) {
    score += 1
  }
  if (password.length >= 12) {
    score += 1
  }
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) {
    score += 1
  }
  if (/\d/.test(password)) {
    score += 1
  }
  if (/[^A-Z0-9]/i.test(password)) {
    score += 1
  }

  if (score <= 1) {
    return { level: 'weak', text: '强度：弱' }
  }
  if (score <= 3) {
    return { level: 'medium', text: '强度：中' }
  }
  return { level: 'strong', text: '强度：强' }
}

export function useSecurityPage() {
  const info = ref<PasswordInfo | null>(null)
  const saving = ref(false)

  const currentPassword = ref('')
  const newPassword = ref('')
  const confirmPassword = ref('')
  const submitted = ref(false)

  const strength = computed(() => passwordStrength(newPassword.value))
  const sourceLabel = computed(() => (info.value ? SOURCE_LABELS[info.value.source] : '—'))
  const isDefaultPassword = computed(() => info.value?.source === 'default')
  const mismatch = computed(() => Boolean(confirmPassword.value) && newPassword.value !== confirmPassword.value)
  const currentPasswordError = computed(() => (submitted.value && !currentPassword.value ? '请输入当前密码' : ''))
  const newPasswordError = computed(() => (submitted.value && newPassword.value.length < 6 ? '新密码至少 6 位' : ''))
  const confirmPasswordError = computed(() => (
    mismatch.value || (submitted.value && newPassword.value !== confirmPassword.value)
      ? '两次输入的新密码不一致'
      : ''
  ))
  const canSubmit = computed(() => Boolean(
    currentPassword.value
    && newPassword.value.length >= 6
    && newPassword.value === confirmPassword.value
    && !saving.value,
  ))

  async function loadInfo(): Promise<void> {
    try {
      info.value = await requestJson<PasswordInfo>('/api/auth/password-info', {
        errorToast: '加载密码状态失败：',
      })
    } catch {
      // 错误提示已由 requestJson 处理
    }
  }

  async function submit(): Promise<void> {
    if (saving.value) {
      return
    }
    if (!canSubmit.value) {
      submitted.value = true
      const firstInvalidId = !currentPassword.value
        ? 'security-current'
        : newPassword.value.length < 6
          ? 'security-new'
          : 'security-confirm'
      showToast(
        !currentPassword.value
          ? '请输入当前密码'
          : newPassword.value.length < 6
            ? '新密码至少 6 位'
            : '两次输入的新密码不一致',
        false,
      )
      await nextTick()
      document.getElementById(firstInvalidId)?.focus()
      return
    }
    saving.value = true
    try {
      await requestJson('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: currentPassword.value,
          newPassword: newPassword.value,
        }),
        errorToast: '修改密码失败：',
      })
      submitted.value = false
      currentPassword.value = ''
      newPassword.value = ''
      confirmPassword.value = ''
      showToast('密码已更新，其他设备需重新登录', true)
      await loadInfo()
    } catch {
      // 错误提示已由 requestJson 处理
    } finally {
      saving.value = false
    }
  }

  onMounted(() => {
    void loadInfo()
  })

  return {
    canSubmit,
    confirmPassword,
    confirmPasswordError,
    currentPassword,
    currentPasswordError,
    info,
    isDefaultPassword,
    mismatch,
    newPassword,
    newPasswordError,
    saving,
    sourceLabel,
    strength,
    submit,
  }
}
