import { Dimensions, Platform, StatusBar } from 'react-native';

/**
 * Android 的 edge-to-edge：应用内容会一直铺到状态栏下面。
 * 本项目 targetSdk 36，系统会把窗口内容顶到状态栏后面，顶部需要自己让位，
 * 否则顶栏的按钮会落在状态栏区域里——点按时被系统下拉通知栏吃掉，看起来就是「点了没反应」。
 */
function detectEdgeToEdge(): boolean {
  if (Platform.OS !== 'android') return false;
  const flag = (Platform.constants as unknown as { isEdgeToEdge?: boolean }).isEdgeToEdge;
  if (typeof flag === 'boolean') return flag;
  // 拿不到原生标记时用尺寸判断：edge-to-edge 下 window 与 screen 等高，否则会扣掉状态栏和导航条
  try {
    const win = Dimensions.get('window');
    const scr = Dimensions.get('screen');
    return Math.abs(scr.height - win.height) < 2;
  } catch {
    return false;
  }
}

const edgeToEdge = detectEdgeToEdge();

/** 顶部状态栏需要额外让出的高度（dp）；非 edge-to-edge 环境为 0 */
export const TOP_INSET = edgeToEdge ? (StatusBar.currentHeight || 26) : 0;
