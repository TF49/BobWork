# Bob Work · 线条版平台资源

## 网站

将 `web/` 中的图标和 `site.webmanifest` 复制到网站入口旁，然后把 `web/head.html` 的标签放入入口的 `<head>`。清单采用相对路径，部署在域名根目录或子目录均可。若已有 PWA 清单，合并 `icons` 与颜色字段，保留原应用的 `id`、`start_url` 和 `scope`。

浏览器标签使用微型 SVG，ICO 和 16、32、48 px PNG 可供旧环境取用。Apple Touch Icon 为 180 px 实底 PNG。PWA 包含 192、512 px 两档，每档各有通用图标和可裁切的 `maskable` 版本。后者将标志放在中心 80% 直径的安全圆内。[Web App Manifest 规范](https://www.w3.org/TR/appmanifest/)

## 桌面

| 平台 | 资源 | 接入位置 |
| --- | --- | --- |
| macOS | `desktop/macos/BobWork.icns` | 在支持 ICNS 的打包工具中指定为应用图标，如 Electron Builder 的 `mac.icon`。包含 16 至 1024 像素的常规与 Retina 图层。 |
| Windows | `desktop/windows/BobWork.ico` | 在项目资源或打包工具中指定为应用图标，如 Electron Builder 的 `win.icon`。 |

## iOS 与 iPadOS

将 `ios/AppIcon.appiconset` 放入 Xcode 的 `Assets.xcassets`。在目标的 **App Icons Source** 中选择 `AppIcon`，使用 iOS 的 **Single Size** 模式。内含 1024 × 1024 不透明方形原图，圆角由系统生成。[Apple 图标目录说明](https://developer.apple.com/documentation/xcode/configuring-your-app-icon)

## Android

将 `android/res/` 的内容合并至应用模块的 `src/main/res/`。在 `AndroidManifest.xml` 的 `<application>` 中设置以下两个属性。含 Android 13 单色图层的资源需以 API 33 或以上的 SDK 编译。

```xml
android:icon="@mipmap/bob_work_launcher"
android:roundIcon="@mipmap/bob_work_launcher"
```

API 26 及以上使用可自适应的背景色与矢量前景。API 33 及以上同时提供供桌面主题着色的单色图层。108 dp 画布中的图形落在中心直径 66 dp 的安全圆内。较早的系统可按屏幕密度选用 mdpi 至 xxxhdpi 的位图。[Android 自适应图标说明](https://developer.android.com/develop/ui/compose/system/icon_design_adaptive)

## 品牌字体与变量

将同套 `system/` 目录完整复制到项目，并引入 `brand.css`。使用 `--bw-brand-primary`、`--bw-brand-cursor` 与 `--bw-brand-background` 取得本方案主色、光标色及页面底色。`fonts/` 附 Montserrat Regular、Medium 及 SIL Open Font License。
