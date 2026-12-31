const SHANGHAI_UTC_OFFSET_MS = 8 * 60 * 60 * 1000

export interface ShanghaiUtc8Parts {
  year: string
  month: string
  day: string
  hour: string
  minute: string
  second: string
}

function padDatePart(value: number, length = 2): string {
  return String(value).padStart(length, '0')
}

export function createShanghaiDateTimeFormat(
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat | null {
  try {
    return new Intl.DateTimeFormat(locale, {
      ...options,
      timeZone: 'Asia/Shanghai',
    })
  } catch {
    return null
  }
}

export function parseValidDate(value: string | number): Date | null {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export function getShanghaiUtc8Parts(date: Date): ShanghaiUtc8Parts {
  const shanghaiTime = new Date(date.getTime() + SHANGHAI_UTC_OFFSET_MS)
  return {
    year: padDatePart(shanghaiTime.getUTCFullYear(), 4),
    month: padDatePart(shanghaiTime.getUTCMonth() + 1),
    day: padDatePart(shanghaiTime.getUTCDate()),
    hour: padDatePart(shanghaiTime.getUTCHours()),
    minute: padDatePart(shanghaiTime.getUTCMinutes()),
    second: padDatePart(shanghaiTime.getUTCSeconds()),
  }
}

export function formatWithShanghaiFallback(
  formatter: Intl.DateTimeFormat | null,
  date: Date,
  formatWithIntl: (formatter: Intl.DateTimeFormat, date: Date) => string,
  formatFallback: (parts: ShanghaiUtc8Parts) => string,
): string {
  if (formatter) {
    try {
      return formatWithIntl(formatter, date)
    } catch {
      // 回退到手动 UTC+8 格式化
    }
  }
  return formatFallback(getShanghaiUtc8Parts(date))
}
