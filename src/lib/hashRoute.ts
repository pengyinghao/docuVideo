import type { PageId } from '@/types/app'

export type StyleHubTab = 'videos' | 'discover' | 'pool' | 'manual'

export interface RouteState {
  page: PageId
  projectId?: string
  categoryId?: string
  episodeId?: string
  materialId?: string
  tab?: StyleHubTab
}

const VALID_PAGES = new Set<PageId>([
  'categories',
  'category-videos',
  'style-training',
  'training-result',
  'workbench',
  'export',
  'tasks',
  'settings',
])

const VALID_STYLE_HUB_TABS = new Set<StyleHubTab>(['videos', 'discover', 'pool', 'manual'])

export function parseHashRoute(rawHash: string): RouteState {
  const cleaned = rawHash.replace(/^#\/?/, '').trim()
  if (!cleaned) return { page: 'categories' }

  const [pathPart, queryPart] = cleaned.split('?')
  const rawPage = pathPart.replace(/\/+$/, '')
  const params = new URLSearchParams(queryPart ?? '')

  // Legacy `#/script-voice` route has been merged into the workbench (RV-06).
  // Legacy `#/assets` route has been merged into `style-training` (Style & Assets Hub).
  let normalized = rawPage
  let defaultTab: StyleHubTab | undefined
  if (rawPage === 'script-voice') {
    normalized = 'workbench'
  } else if (rawPage === 'assets') {
    normalized = 'style-training'
    defaultTab = 'discover'
  }

  const page: PageId = VALID_PAGES.has(normalized as PageId)
    ? (normalized as PageId)
    : 'categories'

  const rawTab = params.get('tab') || ''
  const tab: StyleHubTab | undefined = VALID_STYLE_HUB_TABS.has(rawTab as StyleHubTab)
    ? (rawTab as StyleHubTab)
    : defaultTab

  return {
    page,
    projectId: params.get('project') || undefined,
    categoryId: params.get('category') || undefined,
    episodeId: params.get('episode') || undefined,
    materialId: params.get('material') || params.get('materialId') || undefined,
    tab,
  }
}

export function formatHashRoute(state: RouteState): string {
  const params = new URLSearchParams()
  if (state.projectId) params.set('project', state.projectId)
  if (state.categoryId) params.set('category', state.categoryId)
  if (state.episodeId) params.set('episode', state.episodeId)
  if (state.materialId) params.set('material', state.materialId)
  if (state.tab && state.page === 'style-training') params.set('tab', state.tab)
  const qs = params.toString()
  return qs ? `#/${state.page}?${qs}` : `#/${state.page}`
}
