/**
 * 应用内更新配置（AI·LuYao 独立发布仓库，与短剧屋完全分开）。
 * 发版：打 tag v0.38.0、上传 APK 到 GitHub Release、更新根目录 notice.json；
 * 用户也可以在「设置 → 检查更新」里改成其它 owner/repo。
 */
export const DEFAULT_UPDATE_REPO = 'sanshuiiii1234/ai-luyao';

/** 当前版本（与 app.json / android/app/build.gradle 保持一致） */
export const APP_VERSION = '0.37.2';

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
    version: '0.37.2',
    date: '2026-12-30',
    title: 'AI·LuYao v0.37.2',
    notes: [
      '支持应用内检查更新、更新日志与 GitHub 镜像下载安装',
      '更多历史版本说明请查看 GitHub Releases',
    ],
  },
];
