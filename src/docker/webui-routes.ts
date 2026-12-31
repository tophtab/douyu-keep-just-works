export const DOCKER_WEBUI_PAGE_ROUTES = {
  'overview': '/',
  'login': '/Configurations/LoginConfig',
  'collect': '/Configurations/CollectGiftConfig',
  'keepalive': '/Configurations/DailyJobConfig',
  'double-card': '/Configurations/DoubleCardConfig',
  'expiring-gift': '/Configurations/ExpiringGiftConfig',
  'yuba': '/Configurations/YubaCheckInConfig',
  'push': '/Configurations/PushReportConfig',
  'security': '/Configurations/SecurityConfig',
  'logs': '/Logs',
} as const

export type WebUiPageTab = keyof typeof DOCKER_WEBUI_PAGE_ROUTES

export function normalizePagePath(path: string): string {
  if (!path || path === '/') {
    return '/'
  }
  return path.replace(/\/+$/, '') || '/'
}
