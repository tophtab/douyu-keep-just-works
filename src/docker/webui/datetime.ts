import {
  createShanghaiDateTimeFormat,
  formatWithShanghaiFallback,
  parseValidDate,
} from './shanghai-formatter'

const SHANGHAI_MINUTE_FORMATTER = createShanghaiDateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  hourCycle: 'h23',
})

export function formatDate(value: string | null): string {
  if (!value) {
    return '无'
  }

  const date = parseValidDate(value)
  if (!date) {
    return value
  }

  return formatWithShanghaiFallback(
    SHANGHAI_MINUTE_FORMATTER,
    date,
    (formatter, target) => formatter.format(target),
    ({ year, month, day, hour, minute }) => `${year}-${month}-${day} ${hour}:${minute}`,
  )
}
