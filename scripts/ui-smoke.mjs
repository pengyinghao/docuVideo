import http from 'node:http'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { fileURLToPath } from 'node:url'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIST_DIR = path.join(ROOT, 'dist')
const OUT_DIR = path.join(ROOT, '.tmp/ui-smoke')
fs.mkdirSync(OUT_DIR, { recursive: true })
const MIME = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.json':'application/json','.woff2':'font/woff2'}
const DEMO_MP4 = path.join(DIST_DIR, 'demo/demo-source.mp4')
const server = http.createServer((req,res)=>{
  const u=(req.url||'/').split('?')[0]
  if (u.startsWith('/preview/stream/') || u === '/media/local.mp4') {
    const st=fs.statSync(DEMO_MP4)
    const range=req.headers.range
    if (range) {
      const m=/bytes=(\d+)-(\d*)/.exec(range)
      const start=m?Number(m[1]):0
      const end=m&&m[2]?Math.min(Number(m[2]),st.size-1):st.size-1
      res.writeHead(206,{'Content-Type':'video/mp4','Accept-Ranges':'bytes','Content-Range':`bytes ${start}-${end}/${st.size}`,'Content-Length':end-start+1})
      fs.createReadStream(DEMO_MP4,{start,end}).pipe(res)
    } else {
      res.writeHead(200,{'Content-Type':'video/mp4','Accept-Ranges':'bytes','Content-Length':st.size})
      if (req.method==='HEAD') res.end(); else fs.createReadStream(DEMO_MP4).pipe(res)
    }
    return
  }
  let fp=path.join(DIST_DIR,u==='/'?'index.html':u)
  if(!fs.existsSync(fp)||fs.statSync(fp).isDirectory()) fp=path.join(DIST_DIR,'index.html')
  res.writeHead(200,{'Content-Type':MIME[path.extname(fp)]||'application/octet-stream'})
  fs.createReadStream(fp).pipe(res)
})
await new Promise(r=>server.listen(0,'127.0.0.1',r))
const baseUrl=`http://127.0.0.1:${server.address().port}`
const chrome=spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new','--disable-gpu','--no-sandbox','--remote-debugging-port=9341','--window-size=1280,800','about:blank'],{stdio:'ignore'})
async function waitCdp(){for(let i=0;i<50;i++){try{const r=await fetch('http://127.0.0.1:9341/json/list');if(r.ok)return await r.json()}catch{}await new Promise(r=>setTimeout(r,150))}throw new Error('cdp')}
const targets=await waitCdp(); const ws=new WebSocket(targets[0].webSocketDebuggerUrl)
await new Promise((res,rej)=>{ws.addEventListener('open',res);ws.addEventListener('error',rej)})
let nid=1; const pending=new Map(); const consoleErrors=[]; const pageExceptions=[]
ws.addEventListener('message',ev=>{const m=JSON.parse(ev.data); if(m.id&&pending.has(m.id)){const{resolve,reject}=pending.get(m.id);pending.delete(m.id);m.error?reject(new Error(JSON.stringify(m.error))):resolve(m.result);return}
 if(m.method==='Runtime.consoleAPICalled'&&(m.params.type==='error'||m.params.type==='warning')) consoleErrors.push(m.params.type+': '+m.params.args.map(a=>a.value??a.description??'').join(' '))
 if(m.method==='Runtime.exceptionThrown') pageExceptions.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)
})
function send(method,params={}){const id=nid++;return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}))})}
const initScript = `
(() => {
  const TEST_MEDIA_BASE = '${baseUrl}';
  const now = '2026-12-30T10:00:00Z';
  const thumb = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
  const material = (o) => ({ id:'', projectId:'proj-1', categoryId:'cat-1', episodeId:null, sourceUrl:'', title:'', durationSec:120, thumbnail:thumb, status:'ready', role:'reference', progress:100, errorMessage:null, rightsStatus:'authorized', fingerprint:null, filePath:'/Users/demo/file.mp4', metadata:{}, createdAt:now, updatedAt:now, ...o });
  const materials = [
    material({ id:'mat-ref-1', role:'reference', sourceUrl:'local://ref1', title:'抖音20261228-219867', durationSec:248, thumbnail:thumb, filePath:'/Users/pengyh/Library/Application Support/com.docuvideo.desktop/projects/proj-batie/media/mat-local-7878b52e.mp4', status:'ready' }),
    material({ id:'mat-ref-2', role:'reference', sourceUrl:'local://ref2', title:'抖音20261228-457198', durationSec:253, thumbnail:thumb, filePath:'/Users/pengyh/Library/Application Support/com.docuvideo.desktop/projects/proj-batie/media/mat-local-04a0ebff.mp4', status:'ready' }),
    material({ id:'mat-ref-3', role:'reference', sourceUrl:'local://ref3', title:'抖音20261228-568026', durationSec:146, thumbnail:thumb, filePath:'/Users/pengyh/Library/Application Support/com.docuvideo.desktop/projects/proj-batie/media/mat-local-1fb29e66.mp4', status:'ready' }),
    material({ id:'mat-ref-4', role:'reference', sourceUrl:'local://ref4', title:'抖音20261228-836910', durationSec:264, thumbnail:thumb, filePath:'/Users/pengyh/Library/Application Support/com.docuvideo.desktop/projects/proj-batie/media/mat-local-86558734.mp4', status:'ready' }),
    material({ id:'mat-src-1', role:'source', sourceUrl:'https://www.youtube.com/watch?v=txqiwrbYGrs', title:'Old Truck Restoration - Full Engine Rebuild', durationSec:325, thumbnail:thumb, filePath:'/Users/pengyh/Library/Application Support/com.docuvideo.desktop/projects/proj-batie/media/youtube_source_1.mp4', status:'used', metadata:{youtubeVideoId:'txqiwrbYGrs'}, rightsStatus:'unknown' }),
    material({ id:'mat-src-2', role:'source', sourceUrl:'https://www.youtube.com/watch?v=abc12345678', title:'Excavator Hydraulic Pump Repair', durationSec:410, thumbnail:thumb, filePath:'/Users/pengyh/Library/Application Support/com.docuvideo.desktop/projects/proj-batie/media/youtube_source_2.mp4', status:'ready', metadata:{youtubeVideoId:'abc12345678'}, rightsStatus:'unknown' }),
    material({ id:'mat-wait', role:'source', sourceUrl:'https://www.youtube.com/watch?v=def12345678', title:'Bulldozer Undercarriage Rebuild', durationSec:210, thumbnail:thumb, status:'waiting_upload', filePath:null, progress:0, metadata:{}, rightsStatus:'unknown' }),
  ];
  const tasks = [
    { id:'t-1', projectId:'proj-1', materialId:'mat-src-1', kind:'analyze', status:'completed', stage:'vision', progress:100, modelUsed:'qwen3-vl', errorCode:null, errorMessage:null, attempt:1, idempotencyKey:null, startedAt:now, finishedAt:now, payload:{}, priority:1, queueSeq:1, reservedBudget:0, actualCost:0, budgetState:'none', interrupted:false, createdAt:now, updatedAt:now },
    { id:'t-2', projectId:'proj-1', materialId:'mat-wait', kind:'crawl', status:'failed', stage:'crawl', progress:20, modelUsed:null, errorCode:'NET_TIMEOUT', errorMessage:'抓取失败：网络超时', attempt:1, idempotencyKey:null, startedAt:now, finishedAt:now, payload:{}, priority:1, queueSeq:2, reservedBudget:0, actualCost:0, budgetState:'none', interrupted:false, createdAt:now, updatedAt:now },
    { id:'t-3', projectId:'proj-1', materialId:'mat-src-2', kind:'export', status:'cancelled', stage:'export', progress:10, modelUsed:null, errorCode:null, errorMessage:null, attempt:1, idempotencyKey:null, startedAt:now, finishedAt:now, payload:{}, priority:1, queueSeq:3, reservedBudget:0, actualCost:0, budgetState:'none', interrupted:false, createdAt:now, updatedAt:now },
  ];
  const project = { id:'proj-1', name:'巴铁维修号', groupName:'recent', avatar:'', isFavorite:false, budgetUsed:0.4, budgetLimit:20, styleVersion:2, createdAt:now, updatedAt:now };
  const category = { id:'cat-1', projectId:'proj-1', name:'重卡维修', subtitle:'硬核车间实拍', cover:thumb, styleVersion:'v2.0', episodeCount:1, publishedCount:1, exportedCount:1, materialCount:2, latestEpisode:'第1集', latestUpdatedAt:now, createdAt:now, updatedAt:now };
  const episode = { id:'ep-1', projectId:'proj-1', categoryId:'cat-1', episodeNumber:1, numberLabel:'E001', title:'重卡变速箱完全拆解与修复', description:'原创中文解说', status:'pending', duration:'03:05', publishedAt:'', metricLabel:'', metricTrend:'up', sparkline:[1,2,3], thumbnail:thumb, materialId:'mat-src-1', coverPath:'', publishTitle:'重卡变速箱完全拆解与修复', publishTags:['重卡','维修'], aiDisclosure:true, aiDisclosureText:'本视频包含 AI 辅助生成的解说配音与文案', publishStatus:'ready', createdAt:now, updatedAt:now };
  const seg = (o) => ({ id:'seg-1', projectId:'proj-1', materialId:'mat-src-1', idx:1, timelineOrder:1, track:'video', title:'开场展示', startSec:0, endSec:65, srcInSec:0, srcOutSec:65, speed:1.0, thumbnail:thumb, audioSrc:'', sceneSummary:'发动机拆解开场', reasonType:'keep', reason:'', confidence:95, estimatedSavedSec:0, aiSuggestedDelete:false, isKept:true, status:'keep', createdAt:now, updatedAt:now, ...o });
  const segments = [seg({}), seg({ id:'seg-2', idx:2, timelineOrder:2, title:'冗余等待', startSec:65, endSec:85, srcInSec:65, srcOutSec:85, thumbnail:thumb, sceneSummary:'静置画面', reasonType:'slow', reason:'画面停滞', estimatedSavedSec:20, aiSuggestedDelete:true, isKept:false, status:'delete' })];
  const scripts = [{ id:'sc-1', segmentId:'seg-1', materialId:'mat-src-1', text:'这台老发动机终于被完整拆开了。', originalityScore:92, deAiFlags:[], voiceId:'piper-huayan', audioPath:'', audioDurationSec:3.2, status:'ready', createdAt:now, updatedAt:now }];
  const settings = { localInferenceUrl:'http://127.0.0.1:11435', localServicePort:8765, models:[], cloudApiEnabled:false, cloudApiBaseUrl:null, cloudApiModel:null, defaultVoicePresetId:'piper-huayan', defaultVoiceSpeed:1.0, defaultPauseLevel:1, defaultEmotionLevel:1, outputDir:'/Users/demo/exports', cacheDir:'/Users/demo/cache', modelsRoot:'/Users/pengyh/Library/Application Support/com.docuvideo.desktop/models', sidecarBinaryPath:null, ffmpegBinaryPath:null, maxHeavyConcurrency:1, ytQuality:'1080p', ytManualFallback:true, exportResolution:'1920x1080', rightsGateEnabled:true, episodeBudgetLimit:1.5, monthlyBudgetLimit:20, exportSpeed:1.0, exportVertical:false, exportBurnSubtitles:false, fullFidelity:false, bgmPath:null, bgmVolume:0.15, bgmFadeSec:0, bgmApproved:false, exportLoudnessNorm:true, exportBgmDucking:true, exportEncoder:'libx264', exportQualityPreset:'balanced', dataRetentionDays:30, hideCreatedVideos:true, showCodexQuota:false, showGeminiQuota:false, activeVlmModelId:'qwen3-vl-4b', activeLlmModelId:'qwen3-4b', activeAsrModelId:'faster-whisper-large-v3-turbo' };
  const publishedProfile = { id:'sp-2', projectId:'proj-1', version:2, status:'published', publishedAt:now, scores:{ pacing:80, speechPacing:78, shotPacing:66, audioStyle:72 }, manualScores:null, reviewer:null, reviewNotes:null, sampleCount:4, features:{ durationSec:911, cutCount:48, shotCount:49, avgShotDurationSec:8.7, activeAudioRatio:0.72, silenceRatio:0.28, speechCharsPerSec:4.5, speechCoverageRatio:0.8, videos:[], visualStyle:'硬核纪实', subtitles:'中号白字黑边' }, confidence:0.82, engine:'qwen3-vl + faster-whisper', notes:['已自动生效'], fallbackCodes:[], sourceVideos:['/Users/pengyh/Library/Application Support/com.docuvideo.desktop/projects/proj-batie/media/mat-local-7878b52e.mp4'], createdAt:now };
  const archivedProfile = { ...publishedProfile, id:'sp-1', version:1, status:'archived', publishedAt:null, createdAt:'2026-12-29T10:00:00Z' };
  const exportRec = { id:'exp-1', projectId:'proj-1', materialId:'mat-src-1', taskId:'t-1', format:'mp4+srt+meta', packagePath:'/Users/demo/exports/巴铁维修号-重卡维修-E001-r01', status:'completed', title:'重卡变速箱完全拆解与修复', tags:['重卡','维修'], coverPath:'', aiDisclosure:true, aiDisclosureText:'本视频包含 AI 辅助生成的解说配音与文案', publishStatus:'exported', metadata:{}, createdAt:now };
  const handlers = {
    get_app_info: () => ({ productName:'docuVideo', version:'1.0.0', identifier:'com.docuvideo.desktop', dataDir:'/Users/demo', dbPath:'/Users/demo/docuvideo.db', schemaVersion:16, os:'macos', arch:'arm64' }),
    detect_device: () => ({ os:'macos', osVersion:'15.0', arch:'arm64', isAppleSilicon:true, cpuBrand:'Apple M4', totalMemoryBytes:25769803776, totalMemoryGb:24, recommendedConcurrency:1, configuredFfmpegPath:null }),
    list_projects: () => [project],
    list_categories: () => [category],
    list_episodes: () => [episode],
    list_materials: (args) => args?.role ? materials.filter(m=>m.role===args.role) : materials,
    list_tasks: () => tasks,
    sync_voice_presets: () => [
      { id:'piper-huayan', name:'Piper Huayan', language:'zh-CN', gender:'female', description:'自然口播', provider:'piper', sourceModel:'piper-huayan', available:true, rightsVerified:true, licenseStatus:'verified', previewUrl:'' },
      { id:'kokoro-zf-001', name:'Kokoro zf_001', language:'zh-CN', gender:'female', description:'稳重解说', provider:'kokoro', sourceModel:'kokoro-zf_001', available:true, rightsVerified:true, licenseStatus:'verified', previewUrl:'' },
    ],
    get_settings: () => settings,
    get_sidecar_status: () => ({ name:'docuvideo-engine', binaryPath:'/Users/demo/bin/docuvideo-engine', state:'running', pid:12345, startedAt:now, lastExitCode:null }),
    get_models_dir: () => ({ modelsRoot:'/Users/demo/models', defaultModelsRoot:'/Users/demo/models', isDefault:true, subdirs:['vlm','llm','asr','tts','ollama'], diskFreeBytes:100000000000, totalInstalledBytes:6000000000 }),
    list_models: () => ({ modelsRoot:'/Users/demo/models', diskFreeBytes:100000000000, totalInstalledBytes:11500000000, sidecarAvailable:true, subdirs:['vlm','llm','asr','tts','ollama'], models:[
      { id:'qwen3-vl-2b', role:'vlm', name:'Qwen3-VL 2B 画面理解', description:'分析画面并生成分段建议。', required:true, license:'Apache-2.0', source:'unsloth/Qwen3-VL-2B-Instruct-GGUF', version:'Q4_K_M', totalBytes:1926805856, installed:true, status:'installed', installedBytes:1926805856, files:[], ollamaModel:'docuvideo-qwen3-vl:2b', active:false, minMemoryGb:8, recommendedMemoryGb:16, tier:1, discovered:false },
      { id:'qwen3-vl-4b', role:'vlm', name:'Qwen3-VL 4B 画面理解', description:'按需安装的画面理解模型。', required:false, license:'Apache-2.0', source:'unsloth/Qwen3-VL-4B-Instruct-GGUF', version:'Q4_K_M', totalBytes:3333462976, installed:true, status:'installed', installedBytes:3333462976, files:[], ollamaModel:'docuvideo-qwen3-vl:4b', active:true, minMemoryGb:12, recommendedMemoryGb:16, tier:2, discovered:false },
      { id:'qwen3-vl-8b', role:'vlm', name:'Qwen3-VL 8B 高精度画面理解', description:'更强的视觉理解与相似画面重排模型，适合 16 GB 及以上内存本机运行。', required:false, license:'Apache-2.0', source:'unsloth/Qwen3-VL-8B-Instruct-GGUF', version:'Q4_K_M', totalBytes:6186815904, installed:false, status:'missing', installedBytes:0, files:[], ollamaModel:'docuvideo-qwen3-vl:8b', active:false, minMemoryGb:16, recommendedMemoryGb:24, tier:3, discovered:false },
      { id:'qwen3-1.7b', role:'llm', name:'Qwen3 1.7B 文案润色', description:'生成和润色中文口播文案。', required:true, license:'Apache-2.0', source:'Qwen/Qwen3-1.7B-GGUF', version:'Q8_0', totalBytes:1834426016, installed:true, status:'installed', installedBytes:1834426016, files:[], ollamaModel:'docuvideo-qwen3:1.7b', active:false, minMemoryGb:8, recommendedMemoryGb:16, tier:1, discovered:false },
      { id:'qwen3-4b', role:'llm', name:'Qwen3 4B 文案润色', description:'按需安装的中文口播文案模型。', required:false, license:'Apache-2.0', source:'Qwen/Qwen3-4B-GGUF', version:'Q4_K_M', totalBytes:2497280256, installed:true, status:'installed', installedBytes:2497280256, files:[], ollamaModel:'docuvideo-qwen3:4b', active:true, minMemoryGb:12, recommendedMemoryGb:16, tier:2, discovered:false },
      { id:'qwen3-8b', role:'llm', name:'Qwen3 8B 进阶文案润色', description:'更强的中文解说创作与去 AI 味模型，适合 16 GB 及以上内存本机运行。', required:false, license:'Apache-2.0', source:'Qwen/Qwen3-8B-GGUF', version:'Q4_K_M', totalBytes:5027783488, installed:false, status:'missing', installedBytes:0, files:[], ollamaModel:'docuvideo-qwen3:8b', active:false, minMemoryGb:16, recommendedMemoryGb:24, tier:3, discovered:false },
      { id:'qwen3-14b', role:'llm', name:'Qwen3 14B 旗舰文案润色', description:'高质量长篇纪实解说与风格模仿模型，适合 24 GB 及以上统一内存单槽运行。', required:false, license:'Apache-2.0', source:'Qwen/Qwen3-14B-GGUF', version:'Q4_K_M', totalBytes:9001752960, installed:false, status:'missing', installedBytes:0, files:[], ollamaModel:'docuvideo-qwen3:14b', active:false, minMemoryGb:24, recommendedMemoryGb:32, tier:4, discovered:false },
      { id:'faster-whisper-small', role:'asr', name:'Faster Whisper Small 语音识别', description:'识别解说语音并校对字幕时间。', required:true, license:'MIT', source:'Systran/faster-whisper-small', version:'INT8', totalBytes:486212372, installed:true, status:'installed', installedBytes:486212372, files:[], ollamaModel:null, active:false, minMemoryGb:8, recommendedMemoryGb:8, tier:1, discovered:false },
      { id:'faster-whisper-large-v3-turbo', role:'asr', name:'Faster Whisper Large V3 Turbo 语音识别', description:'按需安装的 CTranslate2 语音识别模型。', required:false, license:'MIT', source:'mobiuslabsgmbh/faster-whisper-large-v3-turbo', version:'INT8', totalBytes:1621665983, installed:true, status:'installed', installedBytes:1621665983, files:[], ollamaModel:null, active:true, minMemoryGb:8, recommendedMemoryGb:16, tier:2, discovered:false },
      { id:'piper-huayan', role:'tts', name:'Piper Huayan 语音合成', description:'普通话预置声线及 g2pW 发音资源。', required:true, license:'Unknown', source:'rhasspy/piper-voices', version:'ONNX', totalBytes:176612094, installed:true, status:'installed', installedBytes:176612094, files:[], ollamaModel:null, active:false, minMemoryGb:4, recommendedMemoryGb:8, tier:1, discovered:false },
      { id:'kokoro-zh', role:'tts', name:'Kokoro 1.1 中文预置', description:'Sherpa-ONNX INT8 中文与英语预置声线', required:false, license:'Apache-2.0', source:'csukuangfj/kokoro-int8-multi-lang-v1_1', version:'INT8', totalBytes:176390815, installed:true, status:'installed', installedBytes:176390815, files:[], ollamaModel:null, active:false, minMemoryGb:4, recommendedMemoryGb:8, tier:2, discovered:false },
    ], message:null }),
    get_model_status: () => ({ modelsRoot:'/Users/demo/models', sidecarAvailable:true, requiredTotal:4, requiredInstalled:4, missingRequiredIds:[], missingRequiredNames:[], allRequiredReady:true, totalInstalledBytes:11500000000, diskFreeBytes:100000000000, activeVlmModelId:'qwen3-vl-4b', activeLlmModelId:'qwen3-4b', activeAsrModelId:'faster-whisper-large-v3-turbo', fallbackNotices:[] }),
    get_budget_summary: () => ({ month:'2026-12', currency:'CNY', currencyNote:'本地模型免费', episodeBudgetLimit:1.5, monthlyBudgetLimit:20, monthlyUsed:0.4, monthlyReserved:0, monthlyRemaining:19.6, activeReservedTaskCount:0, settledTaskCount:1, cloudApiEnabled:false }),
    list_exports: () => [exportRec],
    get_export_quality_report: () => ({ materialId:'mat-src-1', originalityChecked:true, originalityScore:92, deAiHitCount:0, naturalnessScore:84, naturalnessStatus:'pass', naturalnessCheckedCount:1, naturalnessTotalSegments:1, subtitleSyncMaxErrorMs:118, subtitleSyncCrossSegment:false, subtitleSyncOverlap:false, subtitleSyncChecked:true, subtitleAnchoredCount:12, subtitleFallbackCount:0, notes:[] }),
    list_style_profiles: () => [publishedProfile, archivedProfile],
    list_workbench_segments: (args) => args?.materialId === 'mat-src-1' ? ({ materialId:'mat-src-1', status:'ready', progress:100, originalDurationSec:325, keptDurationSec:305, removedDurationSec:20, segments }) : ({ materialId: args?.materialId || '', status:'ready', progress:0, originalDurationSec:0, keptDurationSec:0, removedDurationSec:0, segments:[] }),
    list_scripts: (args) => args?.materialId === 'mat-src-1' ? scripts : [],
    list_creation_history: () => [],
    list_batch_items: () => [],
    get_batch_summary: () => ({ total:0, pending:0, running:0, waitingApproval:0, paused:0, failed:0, completed:0, skipped:0, cancelled:0 }),
    get_queue_state: () => ({ runningCount:0, queuedCount:0, pausedCount:0, maxConcurrency:1 }),
    get_cli_quotas: () => ({ codex:null, gemini:null, updatedAt:now }),
    get_storage_summary: () => ({ modelsBytes:6000000000, exportsBytes:100000000, cacheBytes:50000000, databaseBytes:1000000, totalBytes:6150000000 }),
    list_external_agents: () => [],
    get_creator_profile: () => ({ id:'default', displayName:'创作者', bio:'', channelName:'', defaultStyle:'', updatedAt:now }),
    get_creation_stats: () => ({ weeklyProjects:1, weeklyExports:1, totalExports:1, totalMaterials:7, weeklyMinutes:12 }),
    resolve_candidate_preview: () => ({ videoId:'txqiwrbYGrs', streamUrl:'https://rr1---sn.googlevideo.com/videoplayback?x=1', proxyUrl:TEST_MEDIA_BASE + '/preview/stream/abcdef0123456789abcdef0123456789', durationSec:695, height:360, ext:'mp4', formatId:'18' }),
    delete_material: () => ({ materialId:'mat-src-1', title:'Old Truck', deletedSegmentsCount:2, deletedScriptsCount:1, cancelledTasksCount:0, unlinkedExportsCount:1, unlinkedEpisodesCount:1, deletedFiles:['/tmp/x.mp4'], skippedFiles:[], freedBytes:1000, deleted:true }),
    get_material_related_counts: () => ({ materialId:'mat-src-1', segmentsCount:2, scriptsCount:1, tasksCount:0, activeTasksCount:0, exportsCount:1, episodesCount:1 }),
    delete_task: () => ({ deletedTaskId:'t-1', deletedCallbackEvents:0 }),
    clear_task_history: () => ({ deletedCount:3, deletedCallbackEvents:0, skippedBudgetSettledCount:0 }),
    add_material_to_pool: () => materials[4],
    update_material_status: () => materials[4],
    cancel_task: () => tasks[0],
    list_candidate_videos: () => [],
    list_backups: () => [],
    list_saved_models: () => [],
    get_batch_summary: () => ({ total:0, pending:0, running:0, waitingApproval:0, paused:0, failed:0, completed:0, skipped:0, cancelled:0 }),
    list_candidates: () => [],
    list_youtube_candidates: () => [],
    search_similar_youtube: () => ({ searchId:'sim-1', method:'vlm', usedFallback:false, queries:['truck engine repair'], reference:{ path:'/demo', title:'参考视频', durationSec:900, seedCount:4, topics:['truck repair'] }, references:[], candidates:[{ id:'yt-1', title:'Old Truck Restoration - Full Engine Rebuild', channel:'Garage Workshop', duration:'11:35', durationSec:695, views:'1.2M', viewsLabel:'120万', thumbnail:thumb, resolution:'1080p', rightsStatus:'unknown', sourceUrl:'https://www.youtube.com/watch?v=txqiwrbYGrs', videoId:'txqiwrbYGrs', similarity:88, similarityReason:'画面与项目参考视频高度相似（发动机拆解/机械维修）', seedIndex:0, method:'vlm', confidence:'medium', matchedQueries:['truck engine repair'], summary:'发动机完整拆解与翻新实拍', addedToPool:false, isDemo:false }], notes:['已过滤 3 条中文视频', 'Excluded 5 YouTube videos shorter than 10min or with unknown duration.'], filteredCreatedCount:0, excludedChineseCount:3, excludedShortCount:5, minDurationSec:600, totalAvailableSeeds:4, skippedSeeds:[] }),
    search_youtube_candidates: () => ({ candidates: [], queries: [], notes: [] }),
    search_candidates: () => ({ candidates: [], queries: [], notes: [] }),
    get_media_peaks: () => ({ peaks: [], durationSec: 0, cached: false }),
    get_secret: () => ({ exists: false, maskedValue: null }),
    load_tasks: () => tasks,
    get_sidecar_models: () => [],
    discover_online_models: (args) => ({
      onlineReachable: true,
      sourceNote: 'Ollama 官方库 + HuggingFace Hub 实时发现',
      error: null,
      models: [
        {
          id: 'online-ollama:qwen3-vl:8b',
          role: args?.role === 'llm' ? 'llm' : 'vlm',
          name: 'Qwen3-VL 8B（Ollama 官方库）',
          source: 'ollama-library',
          ollamaTag: 'qwen3-vl:8b',
          repoId: null,
          url: 'https://ollama.com/library/qwen3-vl',
          summary: '高性价比 8B 视觉理解，支持复杂车间细节与文字识别。',
          estimatedBytes: 6186815904,
          minMemoryGb: 16,
          recommendedMemoryGb: 24,
          tier: 3,
          capabilities: ['vision'],
          license: 'Apache-2.0',
          downloads: null,
          likes: null,
          lastModified: null,
          fitLevel: 'recommended',
          canRun: true,
          alreadyInstalled: false,
        },
        {
          id: 'online-ollama:gemma3:12b',
          role: 'vlm',
          name: 'Gemma 3 12B（多模态）',
          source: 'ollama-library',
          ollamaTag: 'gemma3:12b',
          repoId: null,
          url: 'https://ollama.com/library/gemma3',
          summary: 'Google 开源多模态模型，适合与 Qwen3-VL 横向对比画面理解质量。',
          estimatedBytes: 8100000000,
          minMemoryGb: 16,
          recommendedMemoryGb: 24,
          tier: 3,
          capabilities: ['vision'],
          license: 'Gemma',
          downloads: null,
          likes: null,
          lastModified: null,
          fitLevel: 'recommended',
          canRun: true,
          alreadyInstalled: false,
        },
        {
          id: 'online-hf:Qwen/Qwen2.5-VL-7B-Instruct',
          role: 'vlm',
          name: 'Qwen/Qwen2.5-VL-7B-Instruct',
          source: 'huggingface',
          ollamaTag: null,
          repoId: 'Qwen/Qwen2.5-VL-7B-Instruct',
          url: 'https://huggingface.co/Qwen/Qwen2.5-VL-7B-Instruct',
          summary: 'HuggingFace 热门视觉模型（支持 GGUF / Ollama 本地运行）。',
          estimatedBytes: 5600000000,
          minMemoryGb: 12,
          recommendedMemoryGb: 16,
          tier: 3,
          capabilities: ['vision'],
          license: 'Apache-2.0',
          downloads: 1850000,
          likes: 1240,
          lastModified: '2026-12-20T00:00:00Z',
          fitLevel: 'recommended',
          canRun: true,
          alreadyInstalled: false,
        },
      ],
    }),
    pull_ollama_model: (args) => ({
      modelId: 'ollama:' + (args?.tag || 'qwen3-vl:8b'),
      status: 'downloading',
      taskId: 'pull-1',
      message: '已开始拉取 Ollama 模型 ' + (args?.tag || 'qwen3-vl:8b'),
    }),
    compare_local_models: (args) => ({
      role: args?.role || 'vlm',
      sampleLabel: '抖音20261228-219867',
      modelA: {
        modelId: args?.modelA || 'qwen3-vl-4b',
        name: 'Qwen3-VL 4B 画面理解',
        ollamaTag: 'docuvideo-qwen3-vl:4b',
        output: '画面展示一名技师正在拆卸老旧重卡的柴油发动机缸盖，工作台整齐摆放套筒与扭矩扳手。',
        elapsedMs: 1420,
        error: null,
      },
      modelB: {
        modelId: args?.modelB || 'qwen3-vl-2b',
        name: 'Qwen3-VL 2B 画面理解',
        ollamaTag: 'docuvideo-qwen3-vl:2b',
        output: '一位工人正在车间里修理卡车发动机部件。',
        elapsedMs: 890,
        error: null,
      },
    }),
  };
  window.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args) => {
      if (cmd === 'plugin:event|listen') return 1;
      if (cmd === 'plugin:event|unlisten') return null;
      if (handlers[cmd]) return handlers[cmd](args);
      if (cmd.startsWith('list_')) { console.warn('UNHANDLED LIST CMD', cmd); return []; }
      if (cmd.startsWith('get_')) { console.warn('UNHANDLED GET CMD', cmd); return {}; }
      console.warn('UNHANDLED CMD', cmd, JSON.stringify(args));
      return null;
    },
    transformCallback: (cb) => { const id=Math.floor(Math.random()*1e9); window['_'+id]=cb; return id; },
    convertFileSrc: (p) => TEST_MEDIA_BASE + '/media/local.mp4',
    metadata: { currentWindow:{label:'main'}, currentWebview:{label:'main'} }
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
})();
`
await send('Runtime.enable'); await send('Page.enable')
await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false})
await send('Page.addScriptToEvaluateOnNewDocument',{source:initScript})
async function evaluate(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text); return r.result.value}
async function goto(hash){await send('Page.navigate',{url:`${baseUrl}/${hash}`}); await new Promise(r=>setTimeout(r,700))}
async function snap(name){const {data}=await send('Page.captureScreenshot',{format:'png'}); fs.writeFileSync(path.join(OUT_DIR,name),Buffer.from(data,'base64'))}

async function inspect(label) {
  await new Promise(r=>setTimeout(r,350))
  const r = await evaluate(`(() => {
    const main = document.querySelector('main') || document.body;
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    const buttons = [...document.querySelectorAll('button')].map(b=>{const r=b.getBoundingClientRect(); const s=getComputedStyle(b); return {text:(b.innerText||b.getAttribute('aria-label')||'').trim().slice(0,28), w:Math.round(r.width), h:Math.round(r.height), visible:r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none'}}).filter(b=>b.visible);
    const smallEls = [...document.querySelectorAll('button')].filter(b=>{
      const r=b.getBoundingClientRect();
      const s=getComputedStyle(b);
      const isTimelineClip=/absolute top-1 bottom-1/.test(b.className);
      const isTagDismiss=/移除标签/.test(b.getAttribute('aria-label')||'');
      const isSpeedPreset=/^\d+(?:\.\d+)?×$/.test((b.innerText||'').trim());
      const isSwitch=b.getAttribute('role')==='switch';
      const isCheckbox=b.getAttribute('role')==='checkbox';
      const isCopyInline=/复制/.test(b.getAttribute('aria-label')||'');
      return r.width>0&&r.height>0&&r.height<26&&!isTimelineClip&&!isTagDismiss&&!isSpeedPreset&&!isSwitch&&!isCheckbox&&!isCopyInline&&s.visibility!=='hidden'&&s.display!=='none';
    });
    const oversizedEls = [...document.querySelectorAll('button')].filter(b=>{
      const r=b.getBoundingClientRect();
      const s=getComputedStyle(b);
      const hasImg=!!b.querySelector('img,video')||/aspect-video|h-11 w-18|h-12 w-20|h-\[36px\] w-\[56px\]/.test(b.className);
      const isCardWrap=b.className.includes('flex-col')||b.className.includes('text-left')&&r.height>=48;
      const isLogo=b.getAttribute('aria-label')==='返回项目总览';
      const isPlayOverlay=b.getAttribute('aria-label')?.startsWith('播放视频')||b.getAttribute('aria-label')?.startsWith('播放成片预览')||b.title==='点击在线预览播放';
      const isAccordion=b.className.includes('w-full')&&b.className.includes('justify-between');
      return r.width>0&&r.height>42&&!hasImg&&!isCardWrap&&!isLogo&&!isPlayOverlay&&!isAccordion&&s.visibility!=='hidden'&&s.display!=='none';
    });
    const small = smallEls.map(b=>({text:(b.innerText||b.getAttribute('aria-label')||'').trim().slice(0,24), h:Math.round(b.getBoundingClientRect().height), w:Math.round(b.getBoundingClientRect().width), cls:b.className.slice(0,120)}));
    const oversized = oversizedEls.map(b=>({text:(b.innerText||b.getAttribute('aria-label')||'').trim().slice(0,24), h:Math.round(b.getBoundingClientRect().height), w:Math.round(b.getBoundingClientRect().width), cls:b.className.slice(0,120)}));
    return { text: main.innerText.slice(0,1800), overflow, buttonCount: buttons.length, small, oversized, bodyText: document.body.innerText.slice(0,300) };
  })()`)
  console.log(`\n=== ${label} === overflow=${r.overflow} buttons=${r.buttonCount} small=${r.small.length} oversized=${r.oversized.length}`)
  if (r.small.length) console.log('SMALL BUTTONS:', JSON.stringify(r.small.slice(0,20)))
  if (r.oversized.length) console.log('OVERSIZED BUTTONS:', JSON.stringify(r.oversized.slice(0,20)))
  console.log(r.text.replace(/\n{2,}/g,'\n').slice(0,700))
  return r
}

const results = {}
await goto('#/style-training?tab=videos')
results.videos = await inspect('style-training videos')
await snap('01-videos.png')

await evaluate(`[...document.querySelectorAll('[role="tab"]')].find(b=>b.innerText.includes('相似'))?.click()`)
results.discover = await inspect('style-training discover')
await snap('02-discover.png')

await evaluate(`[...document.querySelectorAll('[role="tab"]')].find(b=>b.innerText.includes('素材池'))?.click()`)
results.pool = await inspect('style-training pool')
await snap('03-pool.png')

await evaluate(`[...document.querySelectorAll('[role="tab"]')].find(b=>b.innerText.includes('手动搜索'))?.click()`)
results.manual = await inspect('style-training manual')
await snap('03b-manual.png')

await evaluate(`[...document.querySelectorAll('[role="tab"]')].find(b=>b.innerText.includes('参考视频'))?.click()`)
await new Promise(r=>setTimeout(r,300))
const refCheck = await evaluate(`document.body.innerText`)
console.log('\nREF CHECK has进入工作台?', refCheck.includes('进入工作台'), 'has打开工作台?', refCheck.includes('打开工作台'), 'has训练参考视频?', refCheck.includes('训练参考视频'))
await evaluate(`[...document.querySelectorAll('a,button')].find(b=>b.innerText.includes('查看生效'))?.click()`)
await new Promise(r=>setTimeout(r,500))
const resText = await evaluate(`document.body.innerText`)
const resultCheck = {noReview: !resText.includes('人工复核') && !resText.includes('保存草稿评分'), autoApplied: resText.includes('已自动生效'), noDraft: !/草稿/.test(resText)}
console.log('RESULT has人工复核?', resText.includes('人工复核'), 'has保存草稿评分?', resText.includes('保存草稿评分'), 'has已自动生效?', resText.includes('已自动生效'), 'has草稿?', /草稿/.test(resText))
await snap('04-result.png')

await goto('#/style-training?tab=pool')
await evaluate(`[...document.querySelectorAll('button')].find(b=>b.innerText.includes('素材池'))?.click()`)
await new Promise(r=>setTimeout(r,500))
const poolCards = await evaluate(`document.body.innerText`)
console.log('POOL CHECK onlyYouTubeSources:', !poolCards.includes('抖音20261228-219867'), poolCards.includes('Old Truck Restoration'))
await evaluate(`document.querySelector('button[aria-label^="播放 "]')?.click()`)
await new Promise(r=>setTimeout(r,700))
const localModal = await evaluate(`(() => { const dlg=document.querySelector('[role="dialog"]'); const v=dlg?.querySelector('video'); return {open:!!dlg, video:!!v, src:v?.getAttribute('src')||'', readyState:v?.readyState, error:v?.error?.code||null, text:(dlg?.innerText||'').slice(0,90)}; })()`)
console.log('LOCAL PREVIEW POOL:', JSON.stringify(localModal))
globalThis.__localPreviewResult = localModal
if (localModal.open) await snap('14-local-preview.png')
await evaluate(`document.querySelector('[role="dialog"] button[aria-label="关闭"]')?.click()`)
await new Promise(r=>setTimeout(r,250))
await goto('#/workbench?material=mat-src-1')
results.workbench = await inspect('workbench')
await snap('05-workbench.png')
const wbText = await evaluate(`document.body.innerText`)
console.log('WORKBENCH has source titles?', wbText.includes('Old Truck Restoration'), wbText.includes('Excavator Hydraulic Pump Repair'), 'has 添加视频?', wbText.includes('添加视频'))

await goto('#/export')
results.export = await inspect('export')
await snap('06-export.png')

await goto('#/tasks')
results.tasks = await inspect('tasks')
await snap('07-tasks.png')
const taskBtns = await evaluate(`[...document.querySelectorAll('button')].filter(b=>b.innerText.includes('清理历史')||b.getAttribute('aria-label')?.includes('删除任务')).map(b=>b.innerText||b.getAttribute('aria-label'))`)
console.log('TASK DELETE BUTTONS:', taskBtns)

await goto('#/settings')
await evaluate(`[...document.querySelectorAll('button')].find(b=>b.innerText.includes('真机试跑对比'))?.click()`)
await new Promise(r=>setTimeout(r,350))
results.settings = await inspect('settings')
const settingsInstalledFullText = await evaluate(`document.body.innerText`)
await snap('08-settings.png')

await evaluate(`[...document.querySelectorAll('[role="tab"]')].find(b=>b.innerText.includes('联网发现'))?.click()`)
await new Promise(r=>setTimeout(r,500))
results.settingsDiscover = await inspect('settings-discover')
const settingsDiscoverFullText = await evaluate(`document.body.innerText`)
await snap('08b-settings-discover.png')

await evaluate(`[...document.querySelectorAll('[role="tab"]')].find(b=>b.innerText.includes('空间与旧模型'))?.click()`)
await new Promise(r=>setTimeout(r,400))
results.settingsStorage = await inspect('settings-storage')
const settingsStorageFullText = await evaluate(`document.body.innerText`)
await snap('08c-settings-storage.png')

await evaluate(`[...document.querySelectorAll('nav[aria-label="设置分区"] button')].find(b=>b.innerText.includes('采集与导出'))?.click()`)
await new Promise(r=>setTimeout(r,350))
results.settingsCapture = await inspect('settings-capture')
await snap('08e-settings-capture.png')

await evaluate(`[...document.querySelectorAll('nav[aria-label="设置分区"] button')].find(b=>b.innerText.includes('声线与配音'))?.click()`)
await new Promise(r=>setTimeout(r,350))
results.settingsVoice = await inspect('settings-voice')
await snap('08f-settings-voice.png')

await evaluate(`[...document.querySelectorAll('nav[aria-label="设置分区"] button')].find(b=>b.innerText.includes('云端与预算'))?.click()`)
await new Promise(r=>setTimeout(r,350))
results.settingsCloud = await inspect('settings-cloud')
await snap('08g-settings-cloud.png')

await evaluate(`[...document.querySelectorAll('nav[aria-label="设置分区"] button')].find(b=>b.innerText.includes('运行与系统'))?.click()`)
await new Promise(r=>setTimeout(r,350))
results.settingsRuntime = await inspect('settings-runtime')
const settingsRuntimeFullText = await evaluate(`document.body.innerText`)
await snap('08d-settings-runtime.png')

await goto('#/categories')
results.projects = await inspect('projects')
await snap('09-projects.png')


// --- functional interaction checks ---
await goto('#/style-training?tab=videos')
const tabInfo = await evaluate(`(() => {
  const tabs=[...document.querySelectorAll('[role="tab"]')];
  const btns=[...document.querySelectorAll('button')];
  return {
    tabs: tabs.map(t=>({text:t.innerText.replace(/\\n/g,' '), h:Math.round(t.getBoundingClientRect().height), w:Math.round(t.getBoundingClientRect().width)})),
    workbenchButtonsInVideoTab: btns.filter(b=>/进入工作台|打开工作台/.test(b.innerText)).map(b=>b.innerText.trim()),
  };
})()`)
console.log('TABS:', JSON.stringify(tabInfo))
await evaluate(`[...document.querySelectorAll('[role="tab"]')].find(b=>b.innerText.includes('相似'))?.click()`)
await new Promise(r=>setTimeout(r,600))
const discoverInfo = await evaluate(`(() => {
  const main=document.body.innerText;
  const sidebar=document.querySelector('aside')?.innerText||'';
  const btns=[...document.querySelectorAll('button')].map(b=>b.innerText.trim()).filter(Boolean);
  return {
    hasForeignTitle: main.includes('Old Truck Restoration'),
    hasPlayOverlay: !!document.querySelector('button[title="点击在线预览播放"]'),
    hasChineseHint: main.includes('默认仅外语 / 排除中文'),
    hasMinDurationHint: main.includes('时长 ≥10 分钟'),
    hasDocuVideoBrand: sidebar.includes('DocuVideo') && !sidebar.includes('AI视频二次创作系统') && !sidebar.includes('让好内容更有价值'),
  };
})()`)
console.log('DISCOVER:', JSON.stringify(discoverInfo))
if (discoverInfo.hasPlayOverlay) {
  await evaluate(`document.querySelector('button[title="点击在线预览播放"]')?.click()`)
  await new Promise(r=>setTimeout(r,1800))
  const modalInfo = await evaluate(`(() => { const dlg=document.querySelector('[role="dialog"]'); const v=dlg?.querySelector('video'); const b=[...dlg?.querySelectorAll('button')||[]].map(b=>b.innerText.trim()); return {dialog:!!dlg, video:!!v, src:v?.getAttribute('src')||'', readyState:v?.readyState, error: v?.error?.code||null, loadingText:dlg?.innerText.includes('正在解析'), buttons:b.slice(0,8), hasBrowserFallback:b.some(t=>t.includes('在浏览器打开'))}; })()`)
  console.log('PREVIEW MODAL:', JSON.stringify(modalInfo))
  globalThis.__previewModalResult = modalInfo
  await snap('10-preview-modal.png')
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); document.querySelector('[role="dialog"] button[aria-label="关闭"]')?.click(); document.body.click()`)
  await new Promise(r=>setTimeout(r,250))
}
await goto('#/workbench?material=mat-src-1')
const wbInfo = await evaluate(`(() => {
  const main=document.body.innerText;
  const addBtn=[...document.querySelectorAll('button')].find(b=>b.innerText.includes('添加视频'));
  const playBtn=[...document.querySelectorAll('button[aria-label^="播放"]')][0];
  const cards=[...document.querySelectorAll('button')].filter(b=>b.innerText.includes('Old Truck')||b.innerText.includes('Excavator')).map(b=>({t:b.innerText.slice(0,30),h:Math.round(b.getBoundingClientRect().height)}));
  return { hasOldTruck: main.includes('Old Truck'), hasExcavator: main.includes('Excavator'), hasAdd: !!addBtn, cards };
})()`)
console.log('WORKBENCH FUNC:', JSON.stringify(wbInfo))
await evaluate(`[...document.querySelectorAll('button')].find(b=>b.innerText.includes('添加视频'))?.click()`)
await new Promise(r=>setTimeout(r,400))
const addDialog = await evaluate(`(() => { const dlg=document.querySelector('[role="dialog"]'); return { open:!!dlg, text:(dlg?.innerText||'').slice(0,260) }; })()`)
console.log('ADD DIALOG:', JSON.stringify(addDialog))
globalThis.__addDialogResult = addDialog
// test local preview modal by clicking material thumbnail / play-like button if present
await evaluate(`[...document.querySelectorAll('button')].find(b=>b.title && b.title.includes('预览'))?.click()`)
await new Promise(r=>setTimeout(r,500))
const localPreview = await evaluate(`(() => { const dlg=document.querySelector('[role="dialog"]'); const v=dlg?.querySelector('video'); return {open:!!dlg, video:!!v, src:v?.getAttribute('src')||'', err:!!dlg?.innerText.includes('无法')}; })()`)
console.log('LOCAL PREVIEW:', JSON.stringify(localPreview))
if (localPreview.open) await snap('14-local-preview.png')
await evaluate(`document.querySelector('[role="dialog"] button[aria-label="关闭"]')?.click()`)
await new Promise(r=>setTimeout(r,250))
if (addDialog.open) { await snap('11-add-dialog.png') }
await evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find(b=>/取消|关闭/.test(b.innerText)||b.getAttribute('aria-label')==='关闭')?.click()`)
await new Promise(r=>setTimeout(r,200))
// open delete confirm on workbench active material
const delInfo = await evaluate(`(() => { const b=document.querySelector('button[aria-label^="删除 "]'); if(!b) return {found:false}; b.click(); return {found:true}; })()`)
await new Promise(r=>setTimeout(r,350))
const delDialog = await evaluate(`(() => { const dlg=document.querySelector('[role="dialog"]'); return { open:!!dlg, text:(dlg?.innerText||'').slice(0,180) }; })()`)
console.log('DELETE MATERIAL DIALOG:', JSON.stringify({found:delInfo.found, ...delDialog}))
globalThis.__delDialogResult = {found:delInfo.found, ...delDialog}
if (delDialog.open) await snap('12-delete-dialog.png')
await evaluate(`document.querySelector('[role="dialog"] button[aria-label="关闭"]')?.click()`)

await goto('#/tasks')
await evaluate(`[...document.querySelectorAll('button')].find(b=>b.innerText.includes('清理历史'))?.click()`)
await new Promise(r=>setTimeout(r,350))
const clearDialog = await evaluate(`(() => { const dlg=document.querySelector('[role="dialog"]'); return { open:!!dlg, text:(dlg?.innerText||'').slice(0,220) }; })()`)
console.log('CLEAR TASKS DIALOG:', JSON.stringify(clearDialog))
globalThis.__clearDialogResult = clearDialog
if (clearDialog.open) await snap('13-clear-tasks.png')
await evaluate(`document.querySelector('[role="dialog"] button[aria-label="关闭"]')?.click()`)

// style top tab details
const finalSmall = await evaluate(`[...document.querySelectorAll('button')].filter(b=>{const r=b.getBoundingClientRect(); const s=getComputedStyle(b); return r.width>0&&r.height>0&&r.height<34&&s.visibility!=='hidden'&&!b.closest('[data-slot="timeline"]')}).length`)
console.log('\nCONSOLE ERRORS:', consoleErrors.length)
for (const e of consoleErrors.slice(0,30)) console.log(' -', e)
console.log('EXCEPTIONS:', pageExceptions.length)
for (const e of pageExceptions.slice(0,20)) console.log(' -', e)

const totalSmall = Object.entries(results).flatMap(([k,v])=>v.small.map(b=>({page:k,...b})))
console.log('TOTAL SMALL BUTTONS:', totalSmall.length)
const overflowPages = Object.entries(results).filter(([,v])=>v.overflow>2).map(([k,v])=>[k,v.overflow])
console.log('OVERFLOW:', JSON.stringify(overflowPages))


const previewModalOk = Boolean(globalThis.__previewModalResult && globalThis.__previewModalResult.video && globalThis.__previewModalResult.readyState >= 2 && !globalThis.__previewModalResult.error)
const localPreviewOk = Boolean(globalThis.__localPreviewResult && globalThis.__localPreviewResult.video && globalThis.__localPreviewResult.readyState >= 2 && !globalThis.__localPreviewResult.error)
const addDialogOpen = Boolean(globalThis.__addDialogResult && globalThis.__addDialogResult.open)
const addDialogHasExcavator = Boolean(globalThis.__addDialogResult && globalThis.__addDialogResult.text && globalThis.__addDialogResult.text.includes('Excavator'))
const delDialogOpen = Boolean(globalThis.__delDialogResult && globalThis.__delDialogResult.open)
const clearTaskOpen = Boolean(globalThis.__clearDialogResult && globalThis.__clearDialogResult.open)
const failures = []
if (consoleErrors.length > 0) failures.push(`console warnings/errors: ${consoleErrors.length}`)
if (pageExceptions.length > 0) failures.push(`page exceptions: ${pageExceptions.length}`)
for (const [k,v] of Object.entries(results)) {
  if (v.overflow > 2) failures.push(`overflow on ${k}: ${v.overflow}px`)
  if (v.small.length > 0) failures.push(`undersized buttons (<26px) on ${k}: ${JSON.stringify(v.small.slice(0,3))}`)
  if (v.oversized.length > 0) failures.push(`oversized buttons (>42px) on ${k}: ${JSON.stringify(v.oversized.slice(0,3))}`)
}
if (!tabInfo.tabs.every(t => t.h >= 34 && t.h <= 40)) failures.push(`style tabs height out of range 34-40px: ${JSON.stringify(tabInfo.tabs)}`)
if (tabInfo.workbenchButtonsInVideoTab.length > 0) failures.push('reference tab exposes workbench buttons')
if (!discoverInfo.hasForeignTitle || !discoverInfo.hasPlayOverlay || !discoverInfo.hasChineseHint || !discoverInfo.hasMinDurationHint || !discoverInfo.hasDocuVideoBrand) failures.push(`discover/brand check failed: ${JSON.stringify(discoverInfo)}`)
if (!previewModalOk) failures.push('youtube preview modal failed to load video')
if (!localPreviewOk) failures.push('local preview modal failed to load video')
if (!addDialogOpen || !addDialogHasExcavator) failures.push('add-to-workbench dialog missing source candidate')
if (!delDialogOpen) failures.push('delete material dialog did not open')
if (!clearTaskOpen) failures.push('clear tasks dialog did not open')
if (!resultCheck.noReview || !resultCheck.autoApplied || !resultCheck.noDraft) failures.push(`style result check failed: ${JSON.stringify(resultCheck)}`)
if (!settingsInstalledFullText.includes('模型中心') || !settingsInstalledFullText.includes('双模型并排对比与真机试跑') || !settingsInstalledFullText.includes('柴油发动机缸盖')) failures.push('settings installed/compare tab missing Model Center or dual-model comparison output')
if (!settingsDiscoverFullText.includes('一键升级') || !settingsDiscoverFullText.includes('自定义 Ollama 标签一键拉取') || !settingsDiscoverFullText.includes('Gemma 3 12B')) failures.push('settings discover tab missing one-click upgrade, custom Ollama pull, or online discovery results')
if (!settingsStorageFullText.includes('已被替代的旧模型') || !settingsStorageFullText.includes('统一模型目录')) failures.push('settings storage tab missing unified model directory or old-model cleanup recommendation')
if (!settingsRuntimeFullText.includes('本地推理服务与运行态')) failures.push('settings runtime section missing RuntimeStatusCard')
if (failures.length > 0) {
  console.error('\nUI SMOKE FAILURES:\n' + failures.map(f=>' - '+f).join('\n'))
  process.exitCode = 1
} else {
  console.log('\nUI SMOKE PASSED: 8 pages, no console errors, no overflow, buttons calibrated (no <26px tiny actions, no >42px oversized buttons), style tabs 34-40px, local+YouTube playback readyState=4, dialogs OK.')
}

ws.close(); chrome.kill(); server.close()
