# 第三方依赖与资源致谢

AI·LuYao 由**三水**独立开发与维护，应用主体代码不基于任何第三方开源 App，也不再包含小智（xiaozhi）协议兼容模块。以下列出随应用打包或构建时使用的第三方组件与资源，版权归各自权利人所有，并分别遵守其原始许可。

## 运行框架与 npm 依赖

| 组件 | 版本 | 许可 | 用途 |
| --- | --- | --- | --- |
| React Native | 0.88.2 | MIT | 跨平台应用框架 |
| React | 19.3.0 | MIT | UI 运行时 |
| Expo SDK（expo、@expo/metro-runtime、expo-audio、expo-camera、expo-file-system、expo-speech、expo-status-bar） | ~58 | MIT | 原生能力封装与构建工具链 |
| react-native-webview | 14.0.1 | MIT | Live2D 形象渲染容器 |
| @react-native-async-storage/async-storage | 3.2.1 | MIT | 本地配置持久化 |
| jszip | 3.10.2 | MIT / GPLv3 双许可 | 资源包解压 |
| base64-js | ^1.5.1 | MIT | 二进制数据编码 |

## Android 原生与模型资源

| 组件 | 许可 | 说明 |
| --- | --- | --- |
| sherpa-onnx 2.0.4（AAR） | Apache-2.0 | 离线语音识别 / 合成推理引擎 |
| Paraformer 中文 ASR 模型（paraformer-zh-small） | Apache-2.0（模型权重以原发布页为准） | 内置离线识别模型 |
| Kokoro / 晓雅中文 TTS 模型（tts-xiaoya） | Apache-2.0（模型权重以原发布页为准） | 内置离线合成模型与词典 |
| PixiJS（pixi.min.js） | MIT | Live2D 渲染底层 |
| Live2D Cubism Core / Cubism4 Runtime / 示例模型 XiaoTao | 见 `android/app/src/main/assets/live2d/model/THIRD-PARTY-py-moc3-LICENSE.txt` 与 `TOOL-LICENSE.txt`，以及 Live2D 官方许可 | 虚拟形象渲染，仅按 Live2D 许可使用 |

## 下载节点与参考

- 更新镜像节点池参考 [MirrorHub](https://github.com/mihsian77/MirrorHub) 的公开巡检列表；应用内仅在用户检查更新/下载安装包时请求对应镜像与 GitHub Releases API。

## 项目自有部分

- 应用界面、状态机、对话/记忆/外观/显示适配逻辑、应用内更新与站内通知机制、原生更新与显示模块，均为本项目自有代码，许可见 [LICENSE](./LICENSE)。
- 官方更新仓库：<https://github.com/sanshuiiii1234/luyao-ai>
- 更新反馈群：QQ 762945348
