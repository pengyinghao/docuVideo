import type { PageId } from '@/types/app'

export interface RouteState {
  page: PageId
  projectId?: string
  categoryId?: string
  episodeId?: string
  materialId?: string
}

const VALID_PAGES = new Set<PageId>([
  'categories',
  'category-videos',
  'style-training',
  'training-result',
  'assets',
  'workbench',
  'script-voice',
  'export',
  'tasks',
  'settings',
  'profile',
])

export function parseHashRoute(rawHash: string): RouteState {
  const cleaned = rawHash.replace(/^#\/?/, '').trim()
  if (!cleaned) return { page: 'categories' }

  const [pathPart, queryPart] = cleaned.split('?')
  const candidate = pathPart.replace(/\/+$/, '') as PageId
  const page: PageId = VALID_PAGES.has(candidate) ? candidate : 'categories'

  const params = new URLSearchParams(queryPart ?? '')
  return {
    page,
    projectId: params.get('project') || undefined,
    categoryId: params.get('category') || undefined,
    episodeId: params.get('episode') || undefined,
    materialId: params.get('material') || undefined,
  }
}

export function formatHashRoute(state: RouteState): string {
  const params = new URLSearchParams()
  if (state.projectId) params.set('project', state.projectId)
  if (state.categoryId) params.set('category', state.categoryId)
  if (state.episodeId) params.set('episode', state.episodeId)
  if (state.materialId) params.set('material', state.materialId)
  const qs = params.toString()
  return qs ? `#/${state.page}?${qs}` : `#/${state.page}`
}
