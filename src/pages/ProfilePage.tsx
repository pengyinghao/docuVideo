import * as React from 'react'
import {
  Activity,
  ArrowUpRight,
  Camera,
  Copy,
  Database,
  FolderKanban,
  HardDrive,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Star,
  Trash2,
  Upload,
  User,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Progress,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from '@/components/ui'
import { AVATAR_PRESETS } from '@/data/mockData'
import type { AppInfo, BackupRecord, CreationStatsSummary } from '@/lib/tauriBindings'
import { tauriApi } from '@/lib/tauriBridge'
import { formatAppError } from '@/lib/tauriMappers'
import { cn } from '@/lib/utils'
import type {
  AppSettings,
  CategoryItem,
  PageId,
  ProjectAccount,
  UserProfile,
} from '@/types/app'

interface ProfilePageProps {
  profile: UserProfile
  projects: ProjectAccount[]
  activeProjectId: string
  categories: CategoryItem[]
  settings: AppSettings
  creationStats?: CreationStatsSummary | null
  isTauri?: boolean
  appInfo?: AppInfo | null
  onUpdateProfile: (patch: Partial<UserProfile>, message?: string) => void
  onSelectProject: (projectId: string) => void
  onToggleFavoriteProject: (projectId: string) => void
  onCreateProject: (name: string) => void
  onNavigate: (page: PageId) => void
  onNotify: (message: string, tone?: 'success' | 'info' | 'warning' | 'error') => void
}

const LANDING_PAGE_LABELS: Record<string, string> = {
  categories: '分类总览（默认）',
  assets: '素材中心',
  workbench: '解说配音工作台',
  tasks: '任务中心',
}

export function ProfilePage({
  profile,
  projects,
  activeProjectId,
  categories,
  settings,
  creationStats = null,
  isTauri = false,
  appInfo,
  onUpdateProfile,
  onSelectProject,
  onToggleFavoriteProject,
  onCreateProject,
  onNavigate,
  onNotify,
}: ProfilePageProps) {
  const [activeTab, setActiveTab] = React.useState('overview')
  const weeklyStats = React.useMemo(
    () =>
      creationStats?.weekly ?? [
        { date: '--', label: '无数据', tasksCount: 0, exportsCount: 0, materialsCount: 0, episodesCount: 0 },
      ],
    [creationStats]
  )
  const [selectedDayIdx, setSelectedDayIdx] = React.useState(0)
  React.useEffect(() => {
    setSelectedDayIdx(Math.max(0, weeklyStats.length - 1))
  }, [weeklyStats.length])

  const [formNickname, setFormNickname] = React.useState(profile.nickname)
  const [formRoleTitle, setFormRoleTitle] = React.useState(profile.roleTitle)
  const [formBio, setFormBio] = React.useState(profile.bio)
  const [formLocation, setFormLocation] = React.useState(profile.location)
  const [formLandingPage, setFormLandingPage] = React.useState<PageId>(profile.defaultLandingPage)
  const [formTimezone, setFormTimezone] = React.useState(profile.timezone)

  React.useEffect(() => {
    setFormNickname(profile.nickname)
    setFormRoleTitle(profile.roleTitle)
    setFormBio(profile.bio)
    setFormLocation(profile.location)
    setFormLandingPage(profile.defaultLandingPage)
    setFormTimezone(profile.timezone)
  }, [profile])

  const [avatarDialogOpen, setAvatarDialogOpen] = React.useState(false)
  const [newProjectDialogOpen, setNewProjectDialogOpen] = React.useState(false)
  const [newProjectName, setNewProjectName] = React.useState('')
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)

  const [backups, setBackups] = React.useState<BackupRecord[]>([])
  const [backupNote, setBackupNote] = React.useState('')
  const [backupsLoading, setBackupsLoading] = React.useState(false)
  const [backupBusyId, setBackupBusyId] = React.useState<string | null>(null)

  const refreshBackups = React.useCallback(async () => {
    if (!isTauri) return
    setBackupsLoading(true)
    try {
      const list = await tauriApi.listBackups()
      setBackups(list)
    } catch (err) {
      onNotify(formatAppError(err, '读取备份列表失败'), 'error')
    } finally {
      setBackupsLoading(false)
    }
  }, [isTauri, onNotify])

  React.useEffect(() => {
    if (activeTab === 'storage' && isTauri) {
      void refreshBackups()
    }
  }, [activeTab, isTauri, refreshBackups])

  const handleCreateBackup = async () => {
    if (!isTauri) {
      onNotify('浏览器预览模式未挂载 SQLite，请在 Tauri 桌面端执行备份', 'info')
      return
    }
    setBackupBusyId('create')
    try {
      const created = await tauriApi.createBackup(backupNote.trim() || undefined)
      setBackupNote('')
      onNotify(`已创建校验通过的 WAL 备份：${created.id}`)
      await refreshBackups()
    } catch (err) {
      onNotify(formatAppError(err, '创建备份失败'), 'error')
    } finally {
      setBackupBusyId(null)
    }
  }

  const handleRestoreBackup = async (backupId: string) => {
    if (!isTauri) return
    setBackupBusyId(backupId)
    try {
      const res = await tauriApi.restoreBackup(backupId)
      onNotify(res.message)
      await refreshBackups()
    } catch (err) {
      onNotify(formatAppError(err, '恢复备份失败'), 'error')
    } finally {
      setBackupBusyId(null)
    }
  }

  const handleDeleteBackup = async (backupId: string) => {
    if (!isTauri) return
    setBackupBusyId(backupId)
    try {
      await tauriApi.deleteBackup(backupId)
      onNotify(`已删除备份 ${backupId}`)
      await refreshBackups()
    } catch (err) {
      onNotify(formatAppError(err, '删除备份失败'), 'error')
    } finally {
      setBackupBusyId(null)
    }
  }

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  }

  const totalEpisodes = React.useMemo(
    () => categories.reduce((sum, c) => sum + c.episodeCount, 0),
    [categories]
  )
  const totalPublished = React.useMemo(
    () => categories.reduce((sum, c) => sum + c.publishedCount, 0),
    [categories]
  )
  const activeDay = weeklyStats[selectedDayIdx] ?? weeklyStats[0]
  const dayTotal = (d: typeof activeDay) =>
    d.tasksCount + d.exportsCount + d.materialsCount + d.episodesCount
  const chartMax = Math.max(...weeklyStats.map(dayTotal), 4)
  const hasAnyWeeklyActivity = weeklyStats.some((d) => dayTotal(d) > 0)

  const handleCopy = async (text: string, label: string) => {
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(text)
      }
      onNotify(`已复制${label}`)
    } catch {
      onNotify(`已复制${label}`)
    }
  }

  const handleAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onUpdateProfile({ avatar: reader.result }, '头像已更新并同步至顶部导航栏')
        setAvatarDialogOpen(false)
      }
    }
    reader.readAsDataURL(file)
  }

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault()
    const cleanName = formNickname.trim()
    if (!cleanName) {
      onNotify('昵称不能为空', 'warning')
      return
    }
    onUpdateProfile(
      {
        nickname: cleanName,
        roleTitle: formRoleTitle.trim() || '视频创作者',
        bio: formBio.trim(),
        location: formLocation.trim(),
        defaultLandingPage: formLandingPage,
        timezone: formTimezone,
      },
      '本地创作者资料已保存'
    )
  }

  const handleSubmitNewProject = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = newProjectName.trim()
    if (!trimmed) return
    onCreateProject(trimmed)
    setNewProjectName('')
    setNewProjectDialogOpen(false)
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="text-[30px] font-bold tracking-tight text-[var(--foreground)]">个人中心</h1>
          <p className="text-sm text-[var(--ink-secondary)]">
            本地创作者工作区 · 管理资料、项目空间、本机用量与数据存储位置
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => onNavigate('settings')}>
          前往模型与系统设置
          <ArrowUpRight className="h-3.5 w-3.5" />
        </Button>
      </div>

      {/* Identity & Local Usage Summary */}
      <Card className="relative overflow-hidden p-6">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-[#dff5ed]/70 blur-2xl"
        />
        <div className="relative flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
            <button
              type="button"
              onClick={() => setAvatarDialogOpen(true)}
              className="group relative h-20 w-20 shrink-0 cursor-pointer overflow-hidden rounded-2xl border-2 border-[#cce7dc] bg-[var(--accent)] shadow-[var(--shadow-card)] outline-none"
              aria-label="更换头像"
            >
              <img
                src={profile.avatar}
                alt={profile.nickname}
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
              />
              <span className="absolute inset-0 flex items-center justify-center bg-[#173342]/45 text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                <Camera className="h-5 w-5" />
              </span>
            </button>

            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-[22px] font-bold tracking-tight text-[var(--foreground)]">
                  {profile.nickname}
                </h2>
                <Badge variant="default" className="px-2.5 py-0.5 font-semibold">
                  macOS 本地单机版
                </Badge>
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--muted)] px-2.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
                  工作区：{profile.uid === 'UID-802941' ? '演示预览' : '本地 SQLite'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--ink-secondary)]">
                <span className="font-medium text-[var(--foreground)]">{profile.roleTitle}</span>
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5 text-[var(--primary)]" />
                  {profile.location}
                </span>
                <span className="tabular-nums">
                  {isTauri ? `本地启用第 ${profile.joinedDays} 天` : '浏览器演示模式'}
                </span>
              </div>

              <p className="max-w-2xl text-sm leading-relaxed text-[var(--ink-secondary)]">
                {profile.bio}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2.5">
            <Button variant="outline" onClick={() => setActiveTab('info')}>
              <Pencil className="h-4 w-4 text-[var(--primary)]" />
              编辑资料
            </Button>
            <Button onClick={() => setActiveTab('storage')}>
              <HardDrive className="h-4 w-4" />
              本地数据与备份
            </Button>
          </div>
        </div>

        <div className="relative mt-6 grid grid-cols-2 gap-4 border-t border-[var(--surface-divider)] pt-5 sm:grid-cols-4">
          <div>
            <div className="text-xs text-[var(--muted-foreground)]">本地项目空间</div>
            <div className="mt-1 flex items-baseline gap-1.5 tabular-nums">
              <span className="text-2xl font-bold text-[var(--foreground)]">{projects.length}</span>
              <span className="text-xs text-[var(--ink-subtle)]">个项目</span>
            </div>
          </div>
          <div className="sm:border-l sm:border-[var(--surface-divider)] sm:pl-5">
            <div className="text-xs text-[var(--muted-foreground)]">当前项目集数</div>
            <div className="mt-1 flex items-baseline gap-1.5 tabular-nums">
              <span className="text-2xl font-bold text-[var(--foreground)]">{totalEpisodes}</span>
              <span className="text-xs text-[var(--primary)]">已发布 {totalPublished} 集</span>
            </div>
          </div>
          <div className="sm:border-l sm:border-[var(--surface-divider)] sm:pl-5">
            <div className="text-xs text-[var(--muted-foreground)]">本地模型占用</div>
            <div className="mt-1 flex items-baseline gap-1.5 tabular-nums">
              <span className="text-2xl font-bold text-[var(--primary)]">
                {settings.modelCacheGb.toFixed(1)} GB
              </span>
              <span className="text-xs text-[var(--ink-subtle)]">
                {settings.localModels.filter((m) => m.status === 'ready' || m.status === 'installed').length} / {settings.localModels.length} 就绪
              </span>
            </div>
          </div>
          <div className="sm:border-l sm:border-[var(--surface-divider)] sm:pl-5">
            <div className="text-xs text-[var(--muted-foreground)]">临时缓存</div>
            <div className="mt-1 flex items-baseline gap-1.5 tabular-nums">
              <span className="text-2xl font-bold text-[var(--foreground)]">
                {settings.cacheGb.toFixed(1)} GB
              </span>
              <span className="text-xs text-[var(--ink-subtle)]">
                云端 API {settings.cloudApiEnabled ? '已开启' : '默认关闭'}
              </span>
            </div>
          </div>
        </div>
      </Card>

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(String(v))} className="space-y-5">
        <TabsList className="flex w-full flex-wrap justify-start gap-1 rounded-2xl border border-[var(--border)] bg-white p-1.5 sm:inline-flex sm:w-auto">
          <TabsTrigger value="overview" className="px-4 py-2">
            <Activity className="h-4 w-4" />
            本地工作区与统计
          </TabsTrigger>
          <TabsTrigger value="info" className="px-4 py-2">
            <User className="h-4 w-4" />
            创作者资料
          </TabsTrigger>
          <TabsTrigger value="storage" className="px-4 py-2">
            <Database className="h-4 w-4" />
            存储与备份
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          <div className="space-y-5 xl:col-span-7">
            <Card className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-[var(--foreground)]">近 7 日本地创作活动</h2>
                  <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                    汇总 SQLite 真实新增任务、导出、素材与集数，点击柱条查看详情
                  </p>
                </div>
                <Badge variant="neutral" className="tabular-nums">
                  {activeDay.label} · 共 {dayTotal(activeDay)} 项
                </Badge>
              </div>

              {!hasAnyWeeklyActivity ? (
                <div className="mt-5 flex h-44 items-center justify-center rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-subtle)] px-4 text-center text-xs text-[var(--muted-foreground)]">
                  近 7 日暂无新增任务、导出或素材记录（真实数据，无演示填充）。
                </div>
              ) : (
                <div className="mt-5 grid h-44 grid-cols-7 items-end gap-3 px-2 pt-4">
                  {weeklyStats.map((item, idx) => {
                    const count = dayTotal(item)
                    const pct = count === 0 ? 6 : Math.max(16, Math.round((count / chartMax) * 100))
                    const isSelected = idx === selectedDayIdx
                    return (
                      <button
                        key={item.date + idx}
                        type="button"
                        onClick={() => setSelectedDayIdx(idx)}
                        className="group flex h-full cursor-pointer flex-col items-center justify-end gap-2 outline-none"
                      >
                        <span
                          className={cn(
                            'text-xs font-semibold tabular-nums',
                            isSelected ? 'text-[var(--primary-hover)]' : 'text-[var(--ink-subtle)]'
                          )}
                        >
                          {count}
                        </span>
                        <div className="flex w-full max-w-[46px] flex-1 items-end">
                          <div
                            style={{ height: `${pct}%` }}
                            className={cn(
                              'w-full rounded-t-xl transition-[background-color,transform] duration-200',
                              isSelected
                                ? 'bg-gradient-to-t from-[#0e9f8a] to-[#26c7ab]'
                                : count > 0
                                  ? 'bg-[#d8efe6] group-hover:bg-[#a9dfce]'
                                  : 'bg-[#eef4f1]'
                            )}
                          />
                        </div>
                        <span className="text-[11px] text-[var(--ink-subtle)] tabular-nums">{item.label}</span>
                      </button>
                    )
                  })}
                </div>
              )}
              {activeDay && (
                <div className="mt-3 flex flex-wrap gap-3 border-t border-[var(--surface-divider)] pt-3 text-[11px] text-[var(--ink-secondary)] tabular-nums">
                  <span>任务：{activeDay.tasksCount}</span>
                  <span>导出：{activeDay.exportsCount}</span>
                  <span>素材：{activeDay.materialsCount}</span>
                  <span>集数：{activeDay.episodesCount}</span>
                </div>
              )}
            </Card>
          </div>

          <div className="space-y-5 xl:col-span-5">
            <Card className="p-5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--secondary)] text-[var(--primary)]">
                    <FolderKanban className="h-4 w-4" />
                  </span>
                  <div>
                    <h2 className="text-base font-bold text-[var(--foreground)]">本地项目空间</h2>
                    <p className="text-xs text-[var(--muted-foreground)]">数据按项目严格隔离存储</p>
                  </div>
                </div>
                <Button variant="secondary" size="sm" onClick={() => setNewProjectDialogOpen(true)}>
                  <Plus className="h-3.5 w-3.5" />
                  新建项目
                </Button>
              </div>

              <div className="mt-4 divide-y divide-[var(--surface-divider)]">
                {projects.map((proj) => {
                  const isCurrent = proj.id === activeProjectId
                  const pct = Math.min(
                    100,
                    Math.round((proj.budgetUsed / Math.max(settings.episodeBudgetLimit, 0.1)) * 100)
                  )
                  return (
                    <div
                      key={proj.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <img
                          src={proj.avatar}
                          alt={proj.name}
                          loading="lazy"
                          decoding="async"
                          className="h-10 w-10 shrink-0 rounded-xl object-cover ring-1 ring-[var(--input)]"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-bold text-[var(--foreground)]">
                              {proj.name}
                            </span>
                            {isCurrent && (
                              <Badge variant="default" className="px-2 py-0 text-[10px]">
                                当前
                              </Badge>
                            )}
                          </div>
                          <div className="mt-1 flex items-center gap-2 text-xs text-[var(--muted-foreground)] tabular-nums">
                            <span>${proj.budgetUsed.toFixed(2)}</span>
                            <Progress value={pct} className="w-20" trackClassName="h-1.5" />
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onToggleFavoriteProject(proj.id)}
                          aria-label={proj.group === 'favorite' ? '取消收藏项目' : '收藏项目'}
                          className={cn(
                            'inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border transition-colors',
                            proj.group === 'favorite'
                              ? 'border-[#f0d998] bg-[#fef8e6] text-[#d99b1e]'
                              : 'border-[var(--border)] bg-white text-[var(--ink-subtle)]'
                          )}
                        >
                          <Star
                            className={cn('h-4 w-4', proj.group === 'favorite' && 'fill-current')}
                          />
                        </button>
                        {!isCurrent && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => onSelectProject(proj.id)}
                          >
                            切换
                          </Button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="info">
          <Card className="p-6">
            <h2 className="text-base font-bold text-[var(--foreground)]">创作者资料与本地偏好</h2>
            <p className="mt-1 text-xs text-[var(--muted-foreground)]">
              仅用于本地界面展示与导出签名信息；已移除 SaaS 套餐订阅、API 密钥、云账单与多设备登录模块。
            </p>
            <form onSubmit={handleSaveProfile} className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="prof-nickname" className="text-xs font-semibold text-[var(--ink-secondary)]">
                  创作者昵称
                </label>
                <Input
                  id="prof-nickname"
                  value={formNickname}
                  onChange={(e) => setFormNickname(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="prof-role" className="text-xs font-semibold text-[var(--ink-secondary)]">
                  创作定位 / 头衔
                </label>
                <Input
                  id="prof-role"
                  value={formRoleTitle}
                  onChange={(e) => setFormRoleTitle(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="prof-location" className="text-xs font-semibold text-[var(--ink-secondary)]">
                  所在地区
                </label>
                <Input
                  id="prof-location"
                  value={formLocation}
                  onChange={(e) => setFormLocation(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="prof-landing" className="text-xs font-semibold text-[var(--ink-secondary)]">
                  启动默认页面
                </label>
                <Select
                  value={formLandingPage}
                  onValueChange={(v) => setFormLandingPage((v as PageId) ?? 'categories')}
                >
                  <SelectTrigger id="prof-landing" className="w-full">
                    <SelectValue>{LANDING_PAGE_LABELS[formLandingPage] ?? '分类总览'}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(LANDING_PAGE_LABELS).map(([k, label]) => (
                      <SelectItem key={k} value={k}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5 md:col-span-2">
                <label htmlFor="prof-bio" className="text-xs font-semibold text-[var(--ink-secondary)]">
                  个人简介
                </label>
                <Textarea
                  id="prof-bio"
                  rows={3}
                  value={formBio}
                  onChange={(e) => setFormBio(e.target.value)}
                />
              </div>
              <div className="flex items-center justify-end gap-2 md:col-span-2">
                <Button type="submit">保存本地资料</Button>
              </div>
            </form>
          </Card>
        </TabsContent>

        <TabsContent value="storage">
          <Card className="space-y-4 p-6">
            <div>
              <h2 className="text-base font-bold text-[var(--foreground)]">本地数据存储与备份恢复</h2>
              <p className="mt-1 text-xs text-[var(--muted-foreground)]">
                所有项目、分类、集数、EDL 剪辑版本与导出记录均保存在本机 SQLite（WAL 模式）中。
              </p>
            </div>

            <div className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--ink-secondary)]">应用数据目录</span>
                <div className="flex items-center gap-2">
                  <code className="font-mono text-[var(--foreground)]">
                    {appInfo?.dataDir ?? '~/Library/Application Support/com.docuvideo.desktop'}
                  </code>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="复制数据目录路径"
                    onClick={() =>
                      void handleCopy(
                        appInfo?.dataDir ?? '~/Library/Application Support/com.docuvideo.desktop',
                        '数据目录路径'
                      )
                    }
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-divider)] pt-3">
                <span className="font-semibold text-[var(--ink-secondary)]">SQLite 数据库路径</span>
                <code className="font-mono text-[var(--foreground)]">
                  {appInfo?.dbPath ?? '浏览器预览模式（未挂载本地数据库）'}
                </code>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-divider)] pt-3">
                <span className="font-semibold text-[var(--ink-secondary)]">数据库 Schema 版本</span>
                <Badge variant="default" className="tabular-nums">
                  {appInfo ? `v${appInfo.schemaVersion}` : 'mock'}
                </Badge>
              </div>
            </div>

            <div className="space-y-4 rounded-xl border border-[var(--border)] bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-[var(--foreground)]">WAL checkpoint 备份与恢复</h3>
                  <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                    备份前执行 WAL TRUNCATE 并校验 integrity_check；恢复前自动保留原库回滚点。
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    value={backupNote}
                    onChange={(e) => setBackupNote(e.target.value)}
                    placeholder="可选备注（如：导出前快照）"
                    className="h-8 w-48 text-xs"
                    disabled={!isTauri || backupBusyId !== null}
                  />
                  <Button
                    size="sm"
                    onClick={() => void handleCreateBackup()}
                    disabled={backupBusyId !== null}
                  >
                    <Database className="h-3.5 w-3.5" />
                    {backupBusyId === 'create' ? '备份中...' : '立即备份'}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void refreshBackups()}
                    disabled={!isTauri || backupsLoading}
                    aria-label="刷新备份列表"
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5', backupsLoading && 'animate-spin')} />
                  </Button>
                </div>
              </div>

              {!isTauri ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3.5 py-3 text-xs text-[var(--muted-foreground)]">
                  <span>当前为浏览器预览模式（未挂载本地 SQLite）；在 Tauri 桌面端可直接创建、查看并恢复 WAL 备份。</span>
                  <Button variant="outline" size="sm" onClick={() => onNavigate('settings')}>
                    前往存储与缓存设置
                  </Button>
                </div>
              ) : backups.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-5 text-center text-xs text-[var(--muted-foreground)]">
                  {backupsLoading ? '正在扫描备份目录...' : '暂无备份记录，点击「立即备份」生成首个一致性快照。'}
                </div>
              ) : (
                <div className="divide-y divide-[var(--surface-divider)] rounded-lg border border-[var(--border)]">
                  {backups.map((bkp) => (
                    <div
                      key={bkp.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="font-mono font-semibold text-[var(--foreground)]">
                            {bkp.id}
                          </code>
                          <Badge variant="default" className="px-1.5 py-0 text-[10px] tabular-nums">
                            v{bkp.schemaVersion}
                          </Badge>
                          <span className="text-[var(--ink-subtle)] tabular-nums">
                            {formatBytes(bkp.sizeBytes)}
                          </span>
                        </div>
                        <div className="text-[var(--muted-foreground)]">
                          {bkp.note || '手动备份'} · {bkp.createdAt}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={backupBusyId !== null}
                          onClick={() => void handleRestoreBackup(bkp.id)}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          {backupBusyId === bkp.id ? '恢复中...' : '恢复'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={backupBusyId !== null}
                          onClick={() => void handleDeleteBackup(bkp.id)}
                          aria-label={`删除备份 ${bkp.id}`}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Avatar Picker Dialog */}
      <Dialog open={avatarDialogOpen} onOpenChange={setAvatarDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>更换创作者头像</DialogTitle>
            <DialogDescription>可选择预设头像或从本机上传图片（仅保存在本地）。</DialogDescription>
          </DialogHeader>
          <div className="mt-4 grid grid-cols-3 gap-3">
            {AVATAR_PRESETS.map((preset) => (
              <button
                key={preset.src}
                type="button"
                onClick={() => {
                  onUpdateProfile({ avatar: preset.src }, `已切换头像为「${preset.label}」`)
                  setAvatarDialogOpen(false)
                }}
                className="flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border border-[var(--border)] p-2 hover:border-[var(--primary)]"
              >
                <img
                  src={preset.src}
                  alt={preset.label}
                  loading="lazy"
                  decoding="async"
                  className="h-14 w-14 rounded-xl object-cover"
                />
                <span className="text-xs text-[var(--ink-secondary)]">{preset.label}</span>
              </button>
            ))}
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleAvatarUpload}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => fileInputRef.current?.click()}>
              <Upload className="h-4 w-4" />
              上传本地图片
            </Button>
            <DialogClose render={<Button variant="default" />}>完成</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* New Project Dialog */}
      <Dialog open={newProjectDialogOpen} onOpenChange={setNewProjectDialogOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>新建本地项目空间</DialogTitle>
            <DialogDescription>不同项目的素材、分类、集数与任务数据完全隔离。</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmitNewProject} className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="prof-new-proj" className="text-xs font-semibold text-[var(--ink-secondary)]">
                项目名称
              </label>
              <Input
                id="prof-new-proj"
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                placeholder="例如：自然纪录片二创号"
                autoFocus
              />
            </div>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>取消</DialogClose>
              <Button type="submit" disabled={!newProjectName.trim()}>
                确认创建
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
