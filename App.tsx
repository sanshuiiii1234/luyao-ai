import React, { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import {
  buildTheme, DEFAULT_APPEARANCE, FontContext, fontOf, fontScaleOf, isDarkBg, loadAppearance, type Appearance,
} from './src/constants/appearance';
import {
  DEFAULT_DISPLAY_PREFS, DisplayContext, effectiveShape, isCompactShape, loadDisplayPrefs,
  roundInsetOf, saveDisplayPrefs, sizeScaleOf, textScaleOf, type DisplayPrefs,
} from './src/constants/display';
import { RelayScreen } from './src/components/RelayScreen';

/** AI·LuYao：不依赖小智，自己配大模型与语音；支持自选字体、配色与屏幕适配。 */
export default function App() {
  const [appearance, setAppearance] = useState<Appearance>(DEFAULT_APPEARANCE);
  const [prefs, setPrefs] = useState<DisplayPrefs>(DEFAULT_DISPLAY_PREFS);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([loadAppearance(), loadDisplayPrefs()]).then(([a, d]) => {
      if (!alive) return;
      setAppearance(a);
      setPrefs(d);
      setReady(true);
    });
    return () => { alive = false; };
  }, []);

  const updateDisplay = (patch: Partial<DisplayPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      void saveDisplayPrefs(next);
      return next;
    });
  };

  const theme = buildTheme(appearance);
  const scheme = isDarkBg(appearance.bg) ? 'dark' : 'light';
  const displayValue = {
    prefs,
    update: updateDisplay,
    sizeScale: sizeScaleOf(prefs),
    textScale: textScaleOf(prefs),
    shape: effectiveShape(prefs),
    roundInset: roundInsetOf(prefs),
    compact: isCompactShape(prefs),
  };

  return (
    <DisplayContext.Provider value={displayValue}>
      <FontContext.Provider value={{
        fontFamily: fontOf(appearance),
        fontScale: fontScaleOf(appearance) * displayValue.textScale,
      }}>
        <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
        {ready ? <RelayScreen theme={theme} scheme={scheme} appearance={appearance} onChangeAppearance={setAppearance} /> : null}
      </FontContext.Provider>
    </DisplayContext.Provider>
  );
}
