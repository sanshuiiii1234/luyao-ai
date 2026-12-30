/**
 * Live 路遥 · 离线 Live2D 舞台页面
 *
 * 运行在 Android WebView 里，依赖同目录下的 pixi.min.js / live2dcubismcore.min.js / cubism4.min.js，
 * 由 RN 侧通过 window.l2d.* 控制：
 *   window.l2d.load(modelJsonUrl)   加载模型（.model3.json 的 file:// 地址，已由 RN 侧逐段编码）
 *   window.l2d.setState(state)      idle / listening / thinking / speaking（只有 speaking 驱动口型）
 *   window.l2d.setMouth(0..1)       直接指定嘴张开程度
 * 页面通过 ReactNativeWebView.postMessage 回报 { type: 'ready' | 'loading' | 'loaded' | 'error' }。
 * 只做模型自带的眨眼、呼吸、物理与口型，不做视线跟随或点击互动。
 */
(function () {
  'use strict';

  var state = {
    model: null,
    mouthIds: ['ParamMouthOpenY'],
    mouth: 0,
    mouthTarget: 0,
    speaking: false,
  };
  var app = null;

  function post(payload) {
    try {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }
    } catch (e) { /* 忽略 */ }
  }

  window.addEventListener('error', function (e) {
    post({ type: 'error', message: String((e && e.message) || '页面脚本错误') });
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    post({ type: 'error', message: String((r && (r.message || r)) || '模型加载被拒绝') });
  });

  function ensureApp() {
    if (app) return app;
    app = new PIXI.Application({
      resizeTo: window,
      backgroundAlpha: 0, // 透明背景，直接叠在 RN 的淡粉舞台上
      antialias: true,
      autoDensity: true,
      // 上限 1.5 倍：清晰度够用，同时明显减轻 WebGL 填充压力，避免拖慢整个 App
      resolution: Math.min(window.devicePixelRatio || 1, 1.5),
      powerPreference: 'low-power',
    });
    var view = app.view;
    view.style.position = 'absolute';
    view.style.left = '0';
    view.style.top = '0';
    view.style.width = '100%';
    view.style.height = '100%';
    document.getElementById('stage').appendChild(view);
    // 24 帧对 Live2D 足够顺滑，同时省电、少发热、少占用 GPU
    app.ticker.maxFPS = 24;
    app.ticker.add(tick);
    return app;
  }

  /** 底部对齐、水平居中，按窗口大小等比缩放 */
  function fit() {
    var model = state.model;
    if (!model || !app) return;
    var w = app.renderer.screen.width;
    var h = app.renderer.screen.height;
    var mw = model.internalModel.width;
    var mh = model.internalModel.height;
    if (!mw || !mh) return;
    var scale = Math.min(w / mw, h / mh) * 0.98;
    model.scale.set(scale);
    model.x = (w - mw * scale) / 2;
    model.y = h - mh * scale;
  }

  /** 每帧计算口型目标：说话时用几个正弦叠加模拟音节起伏，其余时间闭嘴 */
  function tick() {
    if (!state.model) return;
    if (state.speaking) {
      var t = (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;
      var v = 0.42 + 0.34 * Math.sin(t * 13.1) * Math.sin(t * 4.7 + 0.8) + 0.16 * Math.sin(t * 27.3);
      state.mouthTarget = Math.max(0.05, Math.min(0.95, v));
    } else {
      state.mouthTarget = 0;
    }
    state.mouth += (state.mouthTarget - state.mouth) * 0.35;
  }

  /**
   * 在 motion / 物理更新之后、coreModel.update() 之前写入嘴部参数，
   * 这样既不会被待机动作覆盖，也不会影响模型自己的眨眼和呼吸。
   */
  function hookMouth(model) {
    var im = model.internalModel;
    var ids = (im.lipSyncIds && im.lipSyncIds.length) ? im.lipSyncIds.slice() : ['ParamMouthOpenY'];
    state.mouthIds = ids;
    im.on('beforeModelUpdate', function () {
      var core = im.coreModel;
      for (var i = 0; i < ids.length; i++) {
        try { core.setParameterValueById(ids[i], state.mouth); } catch (e) { /* 该模型没有此参数 */ }
      }
    });
  }

  window.l2d = {
    load: function (url) {
      try {
        ensureApp();
        if (state.model) {
          try { app.stage.removeChild(state.model); state.model.destroy(); } catch (e) { /* 忽略 */ }
          state.model = null;
        }
        state.mouth = 0;
        state.mouthTarget = 0;
        post({ type: 'loading' });
        PIXI.live2d.Live2DModel.from(url, { autoUpdate: true, autoInteract: false })
          .then(function (model) {
            state.model = model;
            hookMouth(model);
            app.stage.addChild(model);
            fit();
            post({
              type: 'loaded',
              width: model.internalModel.width,
              height: model.internalModel.height,
              parts: (model.internalModel.coreModel.getModel ? 1 : 0),
            });
          })
          .catch(function (err) {
            post({ type: 'error', message: String((err && err.message) || err || '模型加载失败') });
          });
      } catch (e) {
        post({ type: 'error', message: String((e && e.message) || e) });
      }
    },
    setState: function (s) {
      state.speaking = (s === 'speaking');
      if (!state.speaking) state.mouthTarget = 0;
    },
    setMouth: function (v) {
      state.speaking = false;
      state.mouthTarget = Math.max(0, Math.min(1, Number(v) || 0));
    },
  };

  document.addEventListener('visibilitychange', function () {
    if (!app) return;
    try {
      if (document.hidden) app.ticker.stop(); else app.ticker.start();
    } catch (e) { /* 忽略 */ }
  });

  window.addEventListener('resize', function () {
    if (app) { try { app.resize(); } catch (e) { /* 忽略 */ } fit(); }
  });

  post({ type: 'ready' });
})();
