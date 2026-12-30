import React, { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import {
  buildTheme, DEFAULT_APPEARANCE, FontContext, fontOf, fontScaleOf, isDarkBg, loadAppearance, type Appearance,
} from './src/constants/appearance';
import { RelayScreen } from './src/components/RelayScreen';

/** AI·LuYao：不依赖小智，自己配大模型与语音；支持自选字体、按键色与背景色。 */
export default function App() {
  const [appearance, setAppearance] = useState<Appearance>(DEFAULT_APPEARANCE);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    loadAppearance().then((a) => {
      if (!alive) return;
      setAppearance(a);
      setReady(true);
    });
    return () => { alive = false; };
  }, []);

  const theme = buildTheme(appearance);
  const scheme = isDarkBg(appearance.bg) ? 'dark' : 'light';

  return (
    <FontContext.Provider value={{ fontFamily: fontOf(appearance), fontScale: fontScaleOf(appearance) }}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      {ready ? <RelayScreen theme={theme} scheme={scheme} appearance={appearance} onChangeAppearance={setAppearance} /> : null}
    </FontContext.Provider>
  );
}
