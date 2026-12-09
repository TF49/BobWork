# 智能体运行时

这里放随应用打包的 DeepSeek Harness 运行时，文件较大，不进版本库：

- `bob-work-runtime`（Windows 为 `bob-work-runtime.exe`）
- `bob-work-runtime-rg`：搜索用的 ripgrep
- `bob-work-runtime-spawn-helper`：仅 macOS，终端辅助程序

三个文件必须同名前缀、放在同一目录，运行时按自身路径加后缀查找另外两个。

生成方式见 `scripts/build-runtime.sh`（macOS/Linux）或 `scripts/build-runtime.ps1`（Windows x64）。目录为空时应用仍可构建，但需要在界面里手动指定运行时位置。
