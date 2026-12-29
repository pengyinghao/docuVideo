use rusqlite::params;

use crate::db::Database;
use crate::error::AppResult;
use crate::models::AppSettings;
use crate::time_util::now_iso8601;

const SEED_V1_MARKER_KEY: &str = "seed_v1_applied";
const SEED_V2_MARKER_KEY: &str = "seed_v2_applied";
const SEED_V3_MARKER_KEY: &str = "seed_v3_applied";
const SEED_V4_MARKER_KEY: &str = "seed_v4_applied";
const APP_SETTINGS_KEY: &str = "app_settings";

/// Demo workbench chapters aligned 1:1 with `INITIAL_CHAPTERS` in `src/data/mockData.ts`.
/// Total duration = 64s across 8 contiguous segments:
/// - Initial state: 5 kept (42s) / 3 deleted (22s), compression ratio ~34.4%
/// - AI suggested delete: 4 segments (ch-2, ch-4, ch-6, ch-7 = 28s)
/// - After `adopt_all_deletion_suggestions`: 4 kept (36s) / 4 deleted (28s), compression ratio ~43.8%
/// - After `restore_all_segments`: 8 kept (64s) / 0 deleted (0s)
type DemoSegmentRow = (
    &'static str,
    i32,
    &'static str,
    f64,
    f64,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    i32,
    f64,
    i32,
    &'static str,
);

type DemoScriptRow = (
    &'static str,
    &'static str,
    i32,
    &'static str,
    &'static str,
    f64,
    i32,
    &'static str,
);

const DEMO_SEGMENTS: &[DemoSegmentRow] = &[
    (
        "ch-1",
        1,
        "开场悬念钩子",
        0.0,
        8.0,
        "/demo/frames/ch-1.jpg",
        "/demo/narration/ch-1.m4a",
        "重载卡车右后轮轴断裂停在陡坡边缘，师傅俯身检查受损轮毂并比划破损位置。",
        "keep",
        "开篇即呈现断轴险情与近景冲击画面，留存价值高，建议保留。",
        96,
        0.0,
        0,
        "keep",
    ),
    (
        "ch-2",
        2,
        "路边寒暄与晃动镜头",
        8.0,
        16.0,
        "/demo/frames/ch-2.jpg",
        "/demo/narration/ch-2.m4a",
        "几名路人在卡车旁来回走动交谈，镜头频繁对着地面和路旁树木摇晃切换。",
        "filler",
        "长时间路边人物闲聊与手持晃动空拍，缺乏有效维修画面推进。",
        94,
        8.0,
        1,
        "delete",
    ),
    (
        "ch-3",
        3,
        "轮毂拆解与加热",
        16.0,
        26.0,
        "/demo/frames/ch-3.jpg",
        "/demo/narration/ch-3.m4a",
        "工人用加长杆撬松锈蚀螺母，随后点燃喷枪炙烤内圈，铁锈冒出白烟并被敲落。",
        "keep",
        "核心工艺步骤，含套筒拆螺栓、氧焊喷枪加热锈死轴承等高信息镜头。",
        95,
        0.0,
        0,
        "keep",
    ),
    (
        "ch-4",
        4,
        "同角度拆螺栓重复",
        26.0,
        34.0,
        "/demo/frames/ch-4.jpg",
        "/demo/narration/ch-4.m4a",
        "固定机位重复拍摄同一侧轮毂螺栓拧下过程，画面内容与前段几乎完全一致。",
        "repeat",
        "与上一拆解段落动作与构图高度重合，视觉信息重复度超过 82%。",
        89,
        8.0,
        1,
        "delete",
    ),
    (
        "ch-5",
        5,
        "手工车床精修轴套",
        34.0,
        44.0,
        "/demo/frames/ch-5.jpg",
        "/demo/narration/ch-5.m4a",
        "金属轴套夹上老式车床高速旋转，刀头削出亮银色铁屑，师傅反复用游标卡尺复核。",
        "keep",
        "展现老师傅核心手艺的关键段落，铁屑飞溅与卡尺测量镜头极具看点。",
        97,
        0.0,
        0,
        "keep",
    ),
    (
        "ch-6",
        6,
        "静默等待冷却与找工具",
        44.0,
        50.0,
        "/demo/frames/ch-6.jpg",
        "/demo/narration/ch-6.m4a",
        "刚车好的部件放在铁盆旁自然降温，学徒转身在杂乱工具架间翻找垫圈与扳手。",
        "slow",
        "节奏偏慢但保留了车间真实氛围，AI 建议压缩，当前暂留待人工确认。",
        76,
        6.0,
        1,
        "keep",
    ),
    (
        "ch-7",
        7,
        "围观空镜过渡",
        50.0,
        56.0,
        "/demo/frames/ch-7.jpg",
        "/demo/narration/ch-7.m4a",
        "远景拍向维修棚外停靠的几辆货车和围观路人，画面长时间静止缺少变化。",
        "no_info",
        "纯围观人群远景与天空空镜，无新动作或故障细节补充。",
        91,
        6.0,
        1,
        "delete",
    ),
    (
        "ch-8",
        8,
        "装车试驾收尾",
        56.0,
        64.0,
        "/demo/frames/ch-8.jpg",
        "/demo/narration/ch-8.m4a",
        "新装好的车轮平稳落地，重卡冒出黑烟缓缓起步驶上坡道，师傅擦汗微笑目送。",
        "keep",
        "完整呈现装复后重卡点火上坡的闭环结果，适合做原创升华收尾。",
        93,
        0.0,
        0,
        "keep",
    ),
];

/// Demo narration scripts aligned 1:1 with `INITIAL_CHAPTERS` (`scriptText`, `originalityScore`, `deAiFlags`).
const DEMO_SCRIPTS: &[DemoScriptRow] = &[
    (
        "ws-1",
        "ch-1",
        1,
        "首先，这辆满载货物的重卡断轴趴窝在坡道边上，你看轮毂内圈都锈死变形了，换作普通修理厂恐怕直接劝退！",
        "00:00 - 00:08",
        8.0,
        93,
        r#"["首先"]"#,
    ),
    (
        "ws-2",
        "ch-2",
        2,
        "路边几个人来回闲聊，镜头一直在地面和树梢之间摇晃，没有有效信息推进。",
        "00:08 - 00:16",
        8.0,
        88,
        r#"[]"#,
    ),
    (
        "ws-3",
        "ch-3",
        3,
        "不仅如此，师傅连液压拉马都没用，直接抄起喷枪对着锈死的轴承加热，金属热胀冷缩那一秒，敲击声听着就解气。",
        "00:16 - 00:26",
        10.0,
        95,
        r#"["不仅如此"]"#,
    ),
    (
        "ws-4",
        "ch-4",
        4,
        "这一段又在固定机位重复拍摄同一侧轮毂拧螺栓，画面信息与前段高度重合。",
        "00:26 - 00:34",
        8.0,
        86,
        r#"[]"#,
    ),
    (
        "ws-5",
        "ch-5",
        5,
        "老式车床上铁屑一圈圈飞出来，他靠一把游标卡尺反复校对，硬是把磨偏的轴套重新抢救了回来。",
        "00:34 - 00:44",
        10.0,
        97,
        r#"[]"#,
    ),
    (
        "ws-6",
        "ch-6",
        6,
        "刚车好的轴套放在铁盆旁慢慢降温，学徒转身在工具架间翻找垫圈。",
        "00:44 - 00:50",
        6.0,
        91,
        r#"[]"#,
    ),
    (
        "ws-7",
        "ch-7",
        7,
        "镜头转向棚外远景，几辆货车和路人长时间静止不动。",
        "00:50 - 00:56",
        6.0,
        85,
        r#"[]"#,
    ),
    (
        "ws-8",
        "ch-8",
        8,
        "新装的车轮平稳落地，重卡点火缓缓驶上坡道，这一趟硬核抢修总算稳稳收工！",
        "00:56 - 01:04",
        8.0,
        96,
        r#"[]"#,
    ),
];

/// Idempotently seeds demo data aligned with `src/data/mockData.ts`.
/// Safe to invoke on every startup: once `seed_v2_applied` exists, user edits are preserved.
/// If a database was previously initialized with the old v1 1200s/6-segment seed and still
/// holds the untouched `seg-27-1` row, it upgrades `mat-batie-27` to the 64s/8-segment demo.
pub fn seed_demo_data(db: &Database) -> AppResult<bool> {
    let mut conn = db.lock()?;

    let v4_seeded: bool = conn
        .query_row(
            "SELECT 1 FROM settings WHERE key = ?1",
            params![SEED_V4_MARKER_KEY],
            |_| Ok(true),
        )
        .unwrap_or(false);

    if v4_seeded {
        return Ok(false);
    }

    let v3_seeded: bool = conn
        .query_row(
            "SELECT 1 FROM settings WHERE key = ?1",
            params![SEED_V3_MARKER_KEY],
            |_| Ok(true),
        )
        .unwrap_or(false);

    let v2_seeded: bool = conn
        .query_row(
            "SELECT 1 FROM settings WHERE key = ?1",
            params![SEED_V2_MARKER_KEY],
            |_| Ok(true),
        )
        .unwrap_or(false);

    let v1_seeded: bool = conn
        .query_row(
            "SELECT 1 FROM settings WHERE key = ?1",
            params![SEED_V1_MARKER_KEY],
            |_| Ok(true),
        )
        .unwrap_or(false);

    let now = now_iso8601();
    let tx = conn.transaction()?;

    if v3_seeded {
        // Align voice presets canonical params and rights/availability metadata (RV-03)
        align_voice_presets_canonical(&tx)?;
        tx.execute(
            "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)",
            params![SEED_V4_MARKER_KEY, "true", now],
        )?;
        tx.commit()?;
        return Ok(true);
    }

    if v2_seeded {
        // Existing v2 database upgrading to schema v4+: seed episodes & backfill material links idempotently
        insert_demo_episodes_and_links(&tx, &now)?;
        align_voice_presets_canonical(&tx)?;
        tx.execute(
            "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)",
            params![SEED_V3_MARKER_KEY, "true", now],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)",
            params![SEED_V4_MARKER_KEY, "true", now],
        )?;
        tx.commit()?;
        return Ok(true);
    }

    if v1_seeded {
        // Upgrade untouched legacy 1200s/6-seg demo seed in place
        let has_legacy_demo: bool = tx
            .query_row(
                "SELECT 1 FROM workbench_segments WHERE id = 'seg-27-1' AND material_id = 'mat-batie-27'",
                [],
                |_| Ok(true),
            )
            .unwrap_or(false);

        if has_legacy_demo {
            tx.execute(
                "UPDATE materials
                 SET duration_sec = 64.0, thumbnail = '/demo/frames/ch-1.jpg', file_path = '/demo/demo-source.mp4', updated_at = ?1
                 WHERE id = 'mat-batie-27' AND ABS(duration_sec - 1200.0) < 0.01",
                params![now],
            )?;
            tx.execute(
                "DELETE FROM scripts WHERE segment_id IN (SELECT id FROM workbench_segments WHERE material_id = 'mat-batie-27' AND id LIKE 'seg-27-%')",
                [],
            )?;
            tx.execute(
                "DELETE FROM workbench_segments WHERE material_id = 'mat-batie-27' AND id LIKE 'seg-27-%'",
                [],
            )?;
            insert_demo_segments_and_scripts(&tx, &now)?;
        }

        insert_demo_episodes_and_links(&tx, &now)?;
        align_voice_presets_canonical(&tx)?;
        tx.execute(
            "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)",
            params![SEED_V2_MARKER_KEY, "true", now],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)",
            params![SEED_V3_MARKER_KEY, "true", now],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)",
            params![SEED_V4_MARKER_KEY, "true", now],
        )?;
        tx.commit()?;
        return Ok(true);
    }

    // 1. Projects (aligned with INITIAL_PROJECTS)
    let projects = [
        (
            "proj-batie",
            "巴铁维修号",
            "favorite",
            "/images/truck-banner.webp",
            1_i32,
            1.24_f64,
            1.50_f64,
        ),
        (
            "proj-aodebiao",
            "奥德彪解说号",
            "recent",
            "/images/cat-truck.webp",
            0_i32,
            0.72_f64,
            1.50_f64,
        ),
        (
            "proj-mukbang",
            "吃播达人号",
            "recent",
            "/images/cat-mukbang.webp",
            0_i32,
            0.48_f64,
            1.50_f64,
        ),
    ];
    for (id, name, group_name, avatar, is_fav, used, limit) in projects {
        tx.execute(
            "INSERT OR IGNORE INTO projects
             (id, name, group_name, avatar, is_favorite, budget_used, budget_limit, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![id, name, group_name, avatar, is_fav, used, limit, now, now],
        )?;
    }

    // 2. Categories (aligned with INITIAL_CATEGORIES)
    let categories = [
        (
            "cat-truck",
            "proj-batie",
            "巴铁维修",
            "硬核维修 · 技术干货 · 励志故事",
            "/images/cat-truck.webp",
            "v3.2",
            27_i64,
            25_i64,
            "第27集",
        ),
        (
            "cat-africa",
            "proj-batie",
            "非洲道路",
            "极端路况 · 卡车运输 · 真实纪实",
            "/images/cat-africa.webp",
            "v2.9",
            19_i64,
            18_i64,
            "第19集",
        ),
        (
            "cat-docu",
            "proj-aodebiao",
            "纪录片",
            "自然奇观 · 人文探索 · 深度纪实",
            "/images/cat-docu.webp",
            "v3.1",
            48_i64,
            46_i64,
            "第48集",
        ),
        (
            "cat-mukbang",
            "proj-mukbang",
            "吃播",
            "硬核美食 · 沉浸音效 · 宵夜解说",
            "/images/cat-mukbang.webp",
            "v3.0",
            36_i64,
            35_i64,
            "第36集",
        ),
    ];
    for (id, proj, name, sub, cover, ver, ep_cnt, pub_cnt, latest) in categories {
        tx.execute(
            "INSERT OR IGNORE INTO categories
             (id, project_id, name, subtitle, cover, style_version, episode_count, published_count, latest_episode, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![id, proj, name, sub, cover, ver, ep_cnt, pub_cnt, latest, now, now],
        )?;
    }

    // 3. Materials (ready / crawling / waiting_upload / failed)
    let materials = [
        (
            "mat-batie-27",
            "proj-batie",
            "https://www.youtube.com/watch?v=docuvideo_27",
            "巴铁硬核维修 第27集",
            64.0_f64,
            "/demo/frames/ch-1.jpg",
            "ready",
            100_i32,
            None::<&str>,
            "cc",
            Some("sha256:batie27-visual-only-demo-64s"),
            Some("/demo/demo-source.mp4"),
            r#"{"channel":"TruckFix Workshop","resolution":"1080p","videoOnly":true,"collection":"巴铁维修","viewsLabel":"48.2万 播放"}"#,
        ),
        (
            "mat-batie-28",
            "proj-batie",
            "https://www.youtube.com/watch?v=docuvideo_28",
            "高原矿区重卡变速箱异响排查与手工翻新实录",
            1455.0_f64,
            "/images/truck-banner.webp",
            "crawling",
            68_i32,
            None::<&str>,
            "cc",
            None::<&str>,
            None::<&str>,
            r#"{"channel":"Himalaya Diesel","resolution":"1080p","videoOnly":true,"collection":"巴铁维修","viewsLabel":"31.7万 播放"}"#,
        ),
        (
            "mat-batie-29",
            "proj-batie",
            "https://www.youtube.com/watch?v=docuvideo_29",
            "印度洋深海渔船检修实拍",
            1330.0_f64,
            "/images/cat-docu.webp",
            "waiting_upload",
            0_i32,
            Some("源站触发风控，等待本地手动上传视频文件"),
            "unknown",
            None::<&str>,
            None::<&str>,
            r#"{"channel":"Harbor Mechanics","resolution":"1080p","videoOnly":true,"collection":"巴铁维修","viewsLabel":"15.8万 播放"}"#,
        ),
        (
            "mat-batie-30",
            "proj-batie",
            "https://www.youtube.com/watch?v=docuvideo_30",
            "非洲红土公路重卡救援实拍",
            865.0_f64,
            "/images/cat-africa.webp",
            "failed",
            24_i32,
            Some("网络连接超时（重试 3 次未响应，可改用本地上传兜底）"),
            "restricted",
            None::<&str>,
            None::<&str>,
            r#"{"channel":"Road Trip Archive","resolution":"1080p","videoOnly":true,"collection":"非洲道路","viewsLabel":"28.9万 播放"}"#,
        ),
    ];
    for (id, proj, url, title, dur, thumb, status, prog, err, rights, fp, fpath, meta) in materials {
        tx.execute(
            "INSERT OR IGNORE INTO materials
             (id, project_id, source_url, title, duration_sec, thumbnail, status, progress, error_message, rights_status, fingerprint, file_path, metadata_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![id, proj, url, title, dur, thumb, status, prog, err, rights, fp, fpath, meta, now, now],
        )?;
    }

    // 4 & 5. Workbench segments (ch-1..ch-8, 64s) + Scripts (ws-1..ws-8)
    insert_demo_segments_and_scripts(&tx, &now)?;

    // 5b. Demo episodes (7 rows aligned with INITIAL_EPISODES) + material category/episode links
    insert_demo_episodes_and_links(&tx, &now)?;

    // 6. Voice presets (4 canonical open-source real-human voice presets; NO voice cloning)
    // Canonical params: { speed, pitch, pauseMs } aligned with Python sidecar.
    // All presets default to rights_verified=0 (unverified) until license clearance is recorded.
    let voices = [
        (
            "voice-docu-male",
            "纪录片沉稳男声",
            "男声 · 低沉",
            "纪实 / 机械",
            "低频扎实、吐字克制，适合机械维修、自然探索与硬核深度解说。",
            "锈死的轮毂在高温喷枪下发出轻微爆裂声，真正的考验才刚刚开始。",
            "Piper zh_CN-huayan-medium",
            0_i32,
            0_i32,
            "unverified",
            r#"{"speed":1.0,"pitch":0.0,"pauseMs":300}"#,
        ),
        (
            "voice-warm-female",
            "温暖治愈女声",
            "女声 · 柔润",
            "人文 / 旅行",
            "呼吸感自然、音色亲和，适合旅行风景、人文故事与慢节奏纪实（槽位待接入）。",
            "黄昏落进山谷，海风把一整天的疲惫都悄悄带走了。",
            "CosyVoice2-0.5B",
            0_i32,
            0_i32,
            "unverified",
            r#"{"speed":0.95,"pitch":0.0,"pauseMs":350}"#,
        ),
        (
            "voice-casual-host",
            "轻松解说男声",
            "男声 · 明快",
            "科普 / 日常",
            "语感松弛、口语自然，适合抖音长视频二创与趣味知识解说（槽位待接入）。",
            "别看这颗螺栓小得不起眼，没了它整辆重卡真得趴窝在半路。",
            "F5-TTS",
            0_i32,
            0_i32,
            "unverified",
            r#"{"speed":1.05,"pitch":0.0,"pauseMs":250}"#,
        ),
        (
            "voice-news-anchor",
            "清晰新闻播报",
            "女声 · 干练",
            "资讯 / 盘点",
            "断句精准、咬字清晰，适合工程盘点、工艺拆解与客观陈述段落（槽位待接入）。",
            "完成轴承校正后，维修团队进行了三组冷启动与载重路试。",
            "Kokoro-82M",
            0_i32,
            0_i32,
            "unverified",
            r#"{"speed":1.0,"pitch":0.0,"pauseMs":220}"#,
        ),
    ];
    for (id, name, gender, style, desc, sample, model, avail, verified, lic, params_json) in voices
    {
        tx.execute(
            "INSERT OR IGNORE INTO voice_presets
             (id, name, gender_label, style_tag, description, sample_text, source_model, is_builtin, available, rights_verified, license_status, params_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8, ?9, ?10, ?11, ?12)",
            params![id, name, gender, style, desc, sample, model, avail, verified, lic, params_json, now],
        )?;
    }

    // 7. Seed demo tasks
    let tasks = [
        (
            "task-27",
            "proj-batie",
            Some("mat-batie-27"),
            "analyze",
            "running",
            "画面分析",
            68_i32,
            Some("docuvideo-qwen3-vl:2b"),
            None::<&str>,
            None::<&str>,
            1_i32,
            Some(now.as_str()),
            None::<&str>,
            r#"{"episodeLabel":"第27集","projectLabel":"巴铁维修","memoryGb":3.2,"thumbnail":"/demo/frames/ch-1.jpg"}"#,
        ),
        (
            "task-28",
            "proj-batie",
            Some("mat-batie-28"),
            "suggest",
            "queued",
            "删减建议",
            0_i32,
            Some("docuvideo-qwen3:1.7b"),
            None::<&str>,
            None::<&str>,
            1_i32,
            None::<&str>,
            None::<&str>,
            r#"{"episodeLabel":"第28集","projectLabel":"巴铁维修","memoryGb":2.8,"thumbnail":"/images/truck-banner.webp"}"#,
        ),
        (
            "task-30",
            "proj-batie",
            Some("mat-batie-30"),
            "crawl",
            "failed",
            "抓取画面",
            24_i32,
            Some("yt-dlp 仅视频流"),
            Some("NET_TIMEOUT"),
            Some("抓取失败：YouTube 网络连接超时，请检查代理或使用手动上传兜底"),
            1_i32,
            Some(now.as_str()),
            Some(now.as_str()),
            r#"{"episodeLabel":"第30集","projectLabel":"非洲道路","memoryGb":0,"thumbnail":"/images/cat-africa.webp"}"#,
        ),
    ];
    for (
        id,
        proj,
        mat,
        kind,
        status,
        stage,
        prog,
        model,
        err_code,
        err_msg,
        attempt,
        started,
        finished,
        payload,
    ) in tasks
    {
        tx.execute(
            "INSERT OR IGNORE INTO tasks
             (id, project_id, material_id, kind, status, stage, progress, model_used, error_code, error_message, attempt, started_at, finished_at, payload_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                id, proj, mat, kind, status, stage, prog, model, err_code, err_msg, attempt,
                started, finished, payload, now, now
            ],
        )?;
    }

    // 8. Default settings + idempotency markers
    let default_settings_json = serde_json::to_string(&AppSettings::default())?;
    tx.execute(
        "INSERT OR IGNORE INTO settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)",
        params![APP_SETTINGS_KEY, default_settings_json, now],
    )?;
    tx.execute(
        "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)",
        params![SEED_V1_MARKER_KEY, "true", now],
    )?;
    tx.execute(
        "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)",
        params![SEED_V2_MARKER_KEY, "true", now],
    )?;
    tx.execute(
        "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)",
        params![SEED_V3_MARKER_KEY, "true", now],
    )?;
    tx.execute(
        "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)",
        params![SEED_V4_MARKER_KEY, "true", now],
    )?;

    tx.commit()?;
    Ok(true)
}

fn align_voice_presets_canonical(tx: &rusqlite::Transaction<'_>) -> AppResult<()> {
    tx.execute(
        "UPDATE voice_presets
         SET source_model = 'Piper zh_CN-huayan-medium',
             params_json = '{\"speed\":1.0,\"pitch\":0.0,\"pauseMs\":300}',
             license_status = 'unverified',
             rights_verified = 0
         WHERE id = 'voice-docu-male'",
        [],
    )?;
    for (id, speed, pause_ms) in [
        ("voice-warm-female", 0.95_f64, 350_i64),
        ("voice-casual-host", 1.05_f64, 250_i64),
        ("voice-news-anchor", 1.0_f64, 220_i64),
    ] {
        let p = format!("{{\"speed\":{speed},\"pitch\":0.0,\"pauseMs\":{pause_ms}}}");
        tx.execute(
            "UPDATE voice_presets
             SET params_json = ?1,
                 available = 0,
                 rights_verified = 0,
                 license_status = 'unverified'
             WHERE id = ?2",
            params![p, id],
        )?;
    }
    Ok(())
}

/// Inserts the 7 demo episodes aligned 1:1 with `INITIAL_EPISODES` in `src/data/mockData.ts`
/// and links existing seeded materials to their category/episode where present.
fn insert_demo_episodes_and_links(tx: &rusqlite::Transaction<'_>, now: &str) -> AppResult<()> {
    type DemoEpisodeRow = (
        &'static str,
        &'static str,
        &'static str,
        i64,
        &'static str,
        &'static str,
        &'static str,
        &'static str,
        &'static str,
        &'static str,
        &'static str,
        &'static str,
        &'static str,
        &'static str,
        Option<&'static str>,
        &'static str,
        &'static str,
    );

    let episodes: &[DemoEpisodeRow] = &[
        (
            "ep-27",
            "proj-batie",
            "cat-truck",
            27,
            "第27集",
            "第27集 断轴重卡轮毂大修",
            "巴铁维修：发动机故障诊断与重型卡车轮毂大修实录",
            "crawling",
            "01:04",
            "--",
            "--",
            "flat",
            "[22,26,24,30,28,34,32]",
            "/demo/frames/ch-1.jpg",
            Some("mat-batie-27"),
            "巴铁维修 第27集：断轴重卡山路抢修与手工车床精磨",
            r#"["巴铁维修","第27集","硬核机械"]"#,
        ),
        (
            "ep-26",
            "proj-batie",
            "cat-truck",
            26,
            "第26集",
            "第26集 发动机大修完成",
            "巴铁维修：大修后的冷启动测试与道路载重验收",
            "exported",
            "14:20",
            "12-28 20:30",
            "播放 12.0万",
            "up",
            "[18,28,34,42,48,60,74]",
            "/images/ep-26.webp",
            None,
            "巴铁维修 第26集：发动机大修与冷启动测试",
            r#"["巴铁维修","第26集"]"#,
        ),
        (
            "ep-25",
            "proj-batie",
            "cat-truck",
            25,
            "第25集",
            "第25集 变速箱维修",
            "巴铁维修：变速箱异响故障排查与手工车床精磨齿轮",
            "published",
            "15:12",
            "12-27 19:10",
            "完播率 62%",
            "up",
            "[24,30,28,38,46,52,62]",
            "/images/ep-25.webp",
            None,
            "巴铁维修 第25集：变速箱异响排查与齿轮精磨",
            r#"["巴铁维修","第25集"]"#,
        ),
        (
            "ep-28",
            "proj-batie",
            "cat-truck",
            28,
            "第28集",
            "第28集 制动系统升级",
            "巴铁维修：高原长下坡气刹制动系统强化改装全流程",
            "pending",
            "13:50",
            "--",
            "--",
            "flat",
            "[20,22,25,24,26,27,26]",
            "/images/ep-28.webp",
            None,
            "巴铁维修 第28集：高原气刹制动系统强化",
            r#"["巴铁维修","第28集"]"#,
        ),
        (
            "ep-docu-48",
            "proj-aodebiao",
            "cat-docu",
            48,
            "第48集",
            "第48集 雪山冰湖秘境",
            "高海拔无人区航拍与冰川融水生态纪实解说",
            "published",
            "16:40",
            "12-28 18:00",
            "播放 24.6万",
            "up",
            "[25,36,44,52,68,76,84]",
            "/images/cat-docu.webp",
            None,
            "纪录片 第48集：雪山冰湖生态纪实",
            r#"["纪录片","雪山冰湖"]"#,
        ),
        (
            "ep-muk-36",
            "proj-mukbang",
            "cat-mukbang",
            36,
            "第36集",
            "第36集 麻辣海鲜大盆宴",
            "沉浸式深夜海鲜大咖实拍与轻快纪实解说",
            "published",
            "11:18",
            "12-26 21:45",
            "完播率 69%",
            "up",
            "[30,38,42,50,58,65,69]",
            "/images/cat-mukbang.webp",
            None,
            "吃播 第36集：深夜麻辣海鲜大盆宴",
            r#"["吃播","海鲜"]"#,
        ),
        (
            "ep-afr-19",
            "proj-batie",
            "cat-africa",
            19,
            "第19集",
            "第19集 猴面包树雨季烂路",
            "非洲红土公路泥泞脱困与重卡车队互助实录",
            "exported",
            "14:05",
            "12-25 19:20",
            "播放 15.8万",
            "up",
            "[20,32,41,49,55,64,72]",
            "/images/cat-africa.webp",
            None,
            "非洲道路 第19集：雨季红土公路重卡脱困",
            r#"["非洲道路","第19集"]"#,
        ),
    ];

    for (
        id,
        proj,
        cat,
        num,
        num_label,
        title,
        desc,
        status,
        dur,
        pub_at,
        metric,
        trend,
        spark,
        thumb,
        mat_id,
        pub_title,
        pub_tags,
    ) in episodes
    {
        // Only insert if parent project and category exist (protects partial test DBs)
        let cat_exists: bool = tx
            .query_row(
                "SELECT 1 FROM categories WHERE id = ?1 AND project_id = ?2",
                params![cat, proj],
                |_| Ok(true),
            )
            .unwrap_or(false);
        if !cat_exists {
            continue;
        }
        let valid_mat = mat_id.and_then(|mid| {
            let ok: bool = tx
                .query_row(
                    "SELECT 1 FROM materials WHERE id = ?1 AND project_id = ?2",
                    params![mid, proj],
                    |_| Ok(true),
                )
                .unwrap_or(false);
            if ok { Some(mid) } else { None }
        });
        let pub_status = match *status {
            "published" => "published",
            "exported" => "exported",
            _ => "draft",
        };
        tx.execute(
            "INSERT OR IGNORE INTO episodes
             (id, project_id, category_id, episode_number, number_label, title, description, status, duration, published_at, metric_label, metric_trend, sparkline_json, thumbnail, material_id, cover_path, publish_title, publish_tags_json, ai_disclosure, ai_disclosure_text, publish_status, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?14, ?16, ?17, 1, '本视频包含 AI 辅助生成的解说配音与文案', ?18, ?19, ?19)",
            params![
                id, proj, cat, num, num_label, title, desc, status, dur, pub_at, metric, trend,
                spark, thumb, valid_mat, pub_title, pub_tags, pub_status, now
            ],
        )?;
    }

    // Backfill material category_id / episode_id where null
    let mat_links: &[(&str, &str, Option<&str>)] = &[
        ("mat-batie-27", "cat-truck", Some("ep-27")),
        ("mat-batie-28", "cat-truck", Some("ep-28")),
        ("mat-batie-29", "cat-truck", None),
        ("mat-batie-30", "cat-africa", None),
    ];
    for (mid, cid, eid) in mat_links {
        let cat_exists: bool = tx
            .query_row("SELECT 1 FROM categories WHERE id = ?1", params![cid], |_| Ok(true))
            .unwrap_or(false);
        if !cat_exists {
            continue;
        }
        let valid_eid = eid.and_then(|e| {
            let ok: bool = tx
                .query_row("SELECT 1 FROM episodes WHERE id = ?1", params![e], |_| Ok(true))
                .unwrap_or(false);
            if ok { Some(e) } else { None }
        });
        tx.execute(
            "UPDATE materials
             SET category_id = COALESCE(category_id, ?1),
                 episode_id = COALESCE(episode_id, ?2)
             WHERE id = ?3",
            params![cid, valid_eid, mid],
        )?;
    }

    Ok(())
}

fn insert_demo_segments_and_scripts(tx: &rusqlite::Transaction<'_>, now: &str) -> AppResult<()> {
    for (
        id,
        idx,
        title,
        start_s,
        end_s,
        thumb,
        audio_src,
        summary,
        rtype,
        reason,
        conf,
        saved,
        suggested,
        status,
    ) in DEMO_SEGMENTS
    {
        let is_kept = if *status == "keep" { 1_i32 } else { 0_i32 };
        tx.execute(
            "INSERT OR IGNORE INTO workbench_segments
             (id, project_id, material_id, idx, timeline_order, track, title, start_sec, end_sec, src_in_sec, src_out_sec, thumbnail, audio_src, scene_summary, reason_type, reason, confidence, estimated_saved_sec, ai_suggested_delete, is_kept, status, created_at, updated_at)
             VALUES (?1, 'proj-batie', 'mat-batie-27', ?2, ?2, 'video', ?3, ?4, ?5, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![
                id, idx, title, start_s, end_s, thumb, audio_src, summary, rtype, reason, conf,
                saved, suggested, is_kept, status, now, now
            ],
        )?;
    }

    for (id, seg_id, idx, text, trange, target_s, score, flags) in DEMO_SCRIPTS {
        let char_count = text.chars().filter(|c| !c.is_whitespace()).count() as i32;
        tx.execute(
            "INSERT OR IGNORE INTO scripts
             (id, segment_id, idx, text, time_range, char_count, target_sec, originality_score, de_ai_flags_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![id, seg_id, idx, text, trange, char_count, target_s, score, flags, now, now],
        )?;
    }

    Ok(())
}
