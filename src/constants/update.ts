/**
 * 应用内更新配置（AI·LuYao 独立发布仓库，与短剧屋完全分开）。
 * 发版：打 tag v0.38.0、上传 APK 到 GitHub Release、更新根目录 notice.json；
 * 更新源固定为本仓库，应用内不显示也不允许修改仓库地址。
 */
export const DEFAULT_UPDATE_REPO = 'sanshuiiii1234/luyao-ai';

/** 当前版本（与 app.json / android/app/build.gradle 保持一致） */
export const APP_VERSION = '0.40.2';

/** 静默检查间隔：24 小时 */
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** 内置更新日志：网络不可用或尚未配置仓库时的兜底展示 */
export interface BuiltinReleaseNote {
  version: string;
  date: string;
  title: string;
  notes: string[];
}

export const BUILTIN_RELEASE_NOTES: BuiltinReleaseNote[] = [
  {
    version: '0.40.2',
    date: '2026-12-31',
    title: 'AI·LuYao v0.40.2',
    notes: [
      '修复下载到 100% 后又被要求重新下载：下载完成状态写入本地持久化，进程被回收或重进应用后仍能识别已下载好的安装包，直接显示「立即安装」',
      '更新页在已下载状态下改为直接提供「已下载，立即安装」，不再重复触发下载；同一安装包不会重复下载',
      '通知栏点击「立即安装」时也会恢复已下载状态，冷启动进程下同样能正确拉起安装',
    ],
  },
  {
    version: '0.40.1',
    date: '2026-12-31',
    title: 'AI·LuYao v0.40.1',
    notes: [
      '恢复「看看」入口：主界面顶栏与 Live 界面均可打开相机，支持单张发送与实时看见（按间隔取帧、仅变化时询问、可记住此刻）',
      '视觉能力只对支持视觉的模型开放：新增 GLM-4V-Flash（免费·视觉）、Qwen2.5-VL 预设，配置页可手动开启视觉开关',
      '应用内更新改为后台下载：前台服务保活，退出应用或锁屏后下载不中断；通知栏显示进度，完成后点击通知直接安装，重进更新页自动恢复进度与安装按钮',
      '移除未被引用的旧版 useLuyao 主逻辑，保留 CameraSheet / observeFrame / callAgent 视觉链路',
    ],
  },
  {
    version: '0.40.0',
    date: '2026-12-31',
    title: 'AI·LuYao v0.40.0',
    notes: [
      '移除小智兼容模块（MQTT / Opus / xiaozhi.me OTA 与相关原生通道），项目主体为纯自有实现',
      '补充 MIT LICENSE 与第三方依赖致谢，明确自有代码与第三方组件边界',
      '开发者署名统一更正为「三水」，更多页与更新页展示完整 GitHub 下载地址',
      '缩放改为整体等比缩小：UI 大小与 DPI 联动作用于全部界面元素与文字，放宽缩小范围，小屏/圆屏默认自动缩小适配',
    ],
  },
  {
    version: '0.39.0',
    date: '2026-12-31',
    title: 'AI·LuYao v0.39.0',
    notes: [
      '修复颜料盘无法调出：改为纯原生调色盘，色相条 + 饱和度/明度面板，拖动实时生效',
      '首次启动新增屏幕适配向导：先确认圆屏/方屏/手机，再实时调节 UI 大小、显示密度（等效 DPI）、字体与圆屏内收',
      '全局 UI 布局优化，支持 UI 缩放与 Wear OS 圆屏/小屏紧凑布局',
      '更多页与更新页标注开发者三水、QQ 群 762945348 与 GitHub 仓库地址',
    ],
  },
  {
    version: '0.38.1',
    date: '2026-12-31',
    title: 'AI·LuYao v0.38.1',
    notes: [
      '下载线路改为自动测速选最快镜像，多线路并行分段下载，速度明显提升',
      '接入 MirrorHub 自动巡检在线节点池，并支持在更新页手动测速选源',
      '单段失败自动切换线路重试',
    ],
  },
  {
    version: '0.38.0',
    date: '2026-12-31',
    title: 'AI·LuYao v0.38.0',
    notes: [
      '外观新增颜料盘选色，支持任意颜色实时预览',
      '颜色选项调整为「主色 / 底色 / 顶栏色」，顶栏可独立配色或恢复自动',
      '设置页签「记忆与日志」更名为「更多」',
      '应用内更新固定为官方仓库，不再显示或修改仓库地址',
    ],
  },
  {
    version: '0.37.2',
    date: '2026-12-30',
    title: 'AI·LuYao v0.37.2',
    notes: [
      '支持应用内检查更新、更新日志与 GitHub 镜像下载安装',
      '更多历史版本说明请查看 GitHub Releases',
    ],
  },
];
