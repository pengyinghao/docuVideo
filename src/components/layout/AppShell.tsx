import * as React from 'react'
import { SidebarNav } from './SidebarNav'
import { TopHeader } from './TopHeader'
import { CreateProjectDialog } from './CreateProjectDialog'
import { ToastBanner } from './ToastBanner'
import type { BatchTaskItem, CategoryItem, PageId, ProjectAccount, ToastNotice, UserProfile } from '@/types/app'

interface AppShellProps {
    activePage: PageId
    onNavigate: (page: PageId) => void
    projects: ProjectAccount[]
    activeProject: ProjectAccount
    onSelectProject: (projectId: string) => void
    onCreateProject: (name: string) => void
    categories: CategoryItem[]
    activeCategory: CategoryItem
    onSelectCategory: (categoryId: string) => void
    userProfile: UserProfile
    budgetUsed: number
    budgetLimit: number
    taskCount: number
    tasks?: BatchTaskItem[]
    isTauri?: boolean
    toast: ToastNotice | null
    children: React.ReactNode
}

export function AppShell({
    activePage,
    onNavigate,
    projects,
    activeProject,
    onSelectProject,
    onCreateProject,
    categories,
    activeCategory,
    onSelectCategory,
    userProfile,
    budgetUsed,
    budgetLimit,
    taskCount,
    tasks = [],
    isTauri = false,
    toast,
    children,
}: AppShellProps) {
    const [newProjectOpen, setNewProjectOpen] = React.useState(false)

    return (
        <div className="flex h-full min-h-screen w-full overflow-hidden bg-[var(--background)] text-[var(--foreground)]">
            <SidebarNav
                activePage={activePage}
                onNavigate={onNavigate}
                budgetUsed={budgetUsed}
                budgetLimit={budgetLimit}
                taskCount={taskCount}
            />

            <div className="mint-canvas-bg relative flex min-w-0 flex-1 flex-col overflow-hidden">
                <TopHeader
                    activePage={activePage}
                    onNavigate={onNavigate}
                    projects={projects}
                    activeProject={activeProject}
                    onSelectProject={onSelectProject}
                    onOpenCreateProject={() => setNewProjectOpen(true)}
                    categories={categories}
                    activeCategory={activeCategory}
                    onSelectCategory={onSelectCategory}
                    userProfile={userProfile}
                    budgetUsed={budgetUsed}
                    budgetLimit={budgetLimit}
                    tasks={tasks}
                    isTauri={isTauri}
                />

                <main className="relative flex-1 overflow-x-hidden overflow-y-auto px-4 py-4 xl:px-7 xl:py-6">
                    {children}
                </main>

                <ToastBanner toast={toast} />
            </div>

            <CreateProjectDialog
                open={newProjectOpen}
                onOpenChange={setNewProjectOpen}
                onCreateProject={onCreateProject}
            />
        </div>
    )
}
