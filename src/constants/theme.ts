export interface Theme {
  bg: string;
  device: string;
  screen: string;
  surface: string;
  header: string;
  headerInk: string;
  headerMuted: string;
  headerSoft: string;
  ink: string;
  muted: string;
  faint: string;
  border: string;
  userBubble: string;
  userInk: string;
  luyaoBubble: string;
  accent: string;
  accentSoft: string;
  /** 填充色按钮/气泡上的文字色 */
  onAccent: string;
  ledRed: string;
  ledGreen: string;
  ledWhite: string;
  input: string;
  danger: string;
}

/** 淡粉主题（浅色）：樱花粉顶栏 + 奶白粉底 + 玫瑰粉强调色 */
export const LIGHT: Theme = {
  bg: '#FFEFF4',
  device: '#FFFFFF',
  screen: '#FFF7FA',
  surface: '#FFFFFF',
  header: '#FFD5E0',
  headerInk: '#8A2B47',
  headerMuted: 'rgba(138,43,71,0.74)',
  headerSoft: 'rgba(255,255,255,0.58)',
  ink: '#3D2A31',
  muted: '#8A6A75',
  faint: '#B79AA4',
  border: '#F6DCE5',
  // 用户气泡使用顶栏同款淡粉（图片取色 #FFD5E0），字用深玫红保证可读
  userBubble: '#FFD5E0',
  userInk: '#8A2B47',
  luyaoBubble: '#FFFFFF',
  accent: '#D64C77',
  accentSoft: '#FFE8F0',
  onAccent: '#FFFFFF',
  ledRed: '#FF5C7F',
  ledGreen: '#4CC38A',
  ledWhite: '#FFFFFF',
  input: '#FCEFF4',
  danger: '#D93A45',
};

/** 淡粉主题（深色）：暗梅子底 + 柔粉强调 */
export const DARK: Theme = {
  bg: '#22141B',
  device: '#2C1A23',
  screen: '#28171F',
  surface: '#33202A',
  header: '#4A2637',
  headerInk: '#FFE1EB',
  headerMuted: 'rgba(255,225,235,0.76)',
  headerSoft: 'rgba(255,255,255,0.12)',
  ink: '#FBEDF2',
  muted: '#D2B4C0',
  faint: '#A38493',
  border: '#4B2E3C',
  userBubble: '#F2A7BD',
  userInk: '#3A1524',
  luyaoBubble: '#3B2330',
  accent: '#FF8FAE',
  accentSoft: '#4A2837',
  onAccent: '#34121F',
  ledRed: '#FF7D97',
  ledGreen: '#6BD3A4',
  ledWhite: '#FFFFFF',
  input: '#3A2230',
  danger: '#FF7B84',
};
