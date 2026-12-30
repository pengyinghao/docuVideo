import { Monitor, Terminal } from 'lucide-react'
import { Card } from '@/components/ui'

/**
 * Rendered when the frontend is opened in a plain browser outside Tauri v2.
 * Browser mode no longer ships static mock datasets pretending features work.
 */
export function DesktopRequiredScreen() {
  return (
    <div className="mint-canvas-bg flex min-h-screen w-full items-center justify-center px-4 py-12 text-[#173342]">
      <Card className="w-full max-w-lg space-y-5 border-[#cde3da] bg-white/95 p-8 shadow-[0_18px_48px_rgba(14,159,138,0.1)]">
        <div className="flex items-center gap-3.5">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#e2f5ee] text-[#0e9f8a]">
            <Monitor className="h-6 w-6" />
          </span>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-[#173342]">
              请在桌面应用中运行 DocuVideo
            </h1>
            <p className="mt-0.5 text-xs text-[#617981]">
              当前为普通浏览器环境，未挂载 Tauri / SQLite 核心与本地 Sidecar
            </p>
          </div>
        </div>

        <p className="text-sm leading-relaxed text-[#46616e]">
          为避免展示与真实数据不一致的静态演示内容，本应用已移除浏览器模拟假数据。项目管理、素材抓取、剪辑工作台、本地模型与成片导出均需通过桌面端真实接口运行。
        </p>

        <div className="rounded-xl border border-[#d6ebe2] bg-[#f4fbf8] p-4">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[#0b6b5c]">
            <Terminal className="h-3.5 w-3.5" />
            本地开发启动命令
          </div>
          <pre className="overflow-x-auto rounded-lg bg-[#10222c] px-3.5 py-2.5 font-mono text-xs text-[#d6f5ec]">
            <code>pnpm tauri dev</code>
          </pre>
        </div>

        <p className="text-xs text-[#7a929e]">
          若已构建桌面安装包，请直接打开 DocuVideo.app / 桌面可执行文件使用。
        </p>
      </Card>
    </div>
  )
}
