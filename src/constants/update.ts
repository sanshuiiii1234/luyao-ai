/**
 * 应用内更新配置（AI·LuYao 独立发布仓库，与短剧屋完全分开）。
 * 发版：打 tag v0.38.0、上传 APK 到 GitHub Release、更新根目录 notice.json；
 * 更新源固定为本仓库，应用内不显示也不允许修改仓库地址。
 */
export const DEFAULT_UPDATE_REPO = 'sanshuiiii1234/luyao-ai';

/** 当前版本（与 app.json / android/app/build.gradle 保持一致） */
export const APP_VERSION = '0.38.1';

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
