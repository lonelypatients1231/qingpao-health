# 轻跑 · Qingpao Health

一个把 **华为运动健康云端数据** 搬到本地 Android App 里的第三方客户端。

不用装华为运动健康 App，不用订阅会员，登录一次就能看自己的睡眠、心率、HRV、运动记录，并接入自己的 AI 模型做训练建议。

> ⚠️ **非官方项目**。与华为公司无关，使用的是华为运动健康网页端（[health.cloud.huawei.com](https://health.cloud.huawei.com/TrainingCamp)）的接口。数据仅存本机，不上传任何第三方服务器。

## 下载安装

[![Release](https://img.shields.io/github/v/release/lonelypatients1231/qingpao-health?color=FF7A45)](https://github.com/lonelypatients1231/qingpao-health/releases/latest)

**直接下载 APK**：[最新版本](https://github.com/lonelypatients1231/qingpao-health/releases/latest)

| 项目 | 值 |
|---|---|
| 包名 | `com.tricy.health` |
| 最低系统 | Android 5.0 (API 21) |
| 体积 | 约 770 KB |
| 签名 | 自签名（debug key），首次安装需允许「未知来源」 |

安装步骤：下载 APK → 传到手机 → 点击安装 → 允许「安装未知来源应用」→ 打开 App → 登录华为账号。

> 校验文件完整性：`release/CHECKSUMS.txt` 里有 SHA256。

---

## 它解决什么问题

华为运动健康的数据只能在自己的 App 里看，且很多分析需要会员。这个项目：

- **数据归你**：所有数据存在手机本地，可导出
- **算法透明**：睡眠评分、准备度每一步计算过程都能展开查看
- **AI 自由**：接自己的模型（OpenAI 兼容 / Anthropic / DeepSeek 等），让它读你的真实数据回答

---

## 功能

### 数据看板

| 模块 | 内容 |
|---|---|
| **总览** | 睡眠评分、准备度双环；静息心率 / HRV / 总睡眠时长；今日运动汇总 |
| **睡眠** | 按天列表 + 单晚详情；近 7 晚睡眠结构堆叠图（深睡/浅睡/REM/清醒）；睡眠评分构成 |
| **运动** | 按类型分组；单次详情含配速、心率区间、GPS 轨迹、功率采样 |
| **AI 问答** | 可自定义模型；能读取你的睡眠/心率/运动/天气数据 |
| **我的** | 账号管理、数据项开关、导出、调试日志 |

### 评分算法

自己实现的两套算法，都可在 App 里展开看计算过程：

**睡眠评分**（0-100）
```
时长 40%  +  质量 40%  +  HRV 20%
              ├ 效率
              ├ 深睡占比
              ├ REM 占比
              └ 夜醒次数
```
- 缺某项时按实际权重归一化（不会当成 0 分拉低）
- **短板惩罚**：任何单项严重异常时总分封顶（避免「好项拉平坏项」）
- 睡眠不足比睡过头扣分更重

**准备度**（0-100）
```
HRV 40%  +  静息心率 25%  +  睡眠 25%  +  压力 10%  +  近期负荷 10%
```
- 用**个人基线**（近 28 天 ln(RMSSD) 均值/标准差），不和别人比
- 静息心率 ±3 bpm 属正常波动，不奖不罚
- 近期训练负荷 = 近 3 天日均 ÷ 更长周期日均

> 与华为官方分数**不追求一致**——华为用的是它的私有模型（可能含体温、血氧、呼吸率）。本项目选择个体化口径，更适合回答「今天该练多狠」。

### 其他

- **FIT 导出**：运动记录导出为标准 `.fit` 文件，可导入 Strava / Garmin
- **原始数据导出**：华为云响应片段存 JSON，用于排查字段问题
- **天气**：wttr.in + open-meteo 双源，按定位显示；定位与天气每 30 分钟自动刷新，回到前台立即刷新
- **调试日志**：环形缓冲（300 条 / 3 天自动清理），可导出，敏感信息自动脱敏

---

## 技术架构

```
┌─────────────────────────────────────────┐
│  Java 原生壳（Android）                   │
│  ├─ WebView 宿主                         │
│  ├─ 华为云 API 客户端（Api.java）          │
│  ├─ 登录流程（LoginActivity.java）         │
│  ├─ 会话固化（SessionStore.java）          │
│  ├─ 凭据加密（CredentialStore.java）       │
│  ├─ FIT 导出（FitExport.java）             │
│  └─ 调试日志（Logger.java）                │
└──────────────┬──────────────────────────┘
               │ JS Bridge
┌──────────────┴──────────────────────────┐
│  Web 层（assets/www/）                    │
│  ├─ app.js      主逻辑 / 渲染             │
│  ├─ score.js    评分算法                  │
│  ├─ chart.js    自绘 SVG 图表             │
│  ├─ plan.js     训练计划 / 配速计算        │
│  ├─ kb.js       跑步知识库                │
│  └─ style.css   深空蓝 + 爱跑橙主题        │
└─────────────────────────────────────────┘
```

### 为什么是混合架构

- **原生**：跨域请求、Cookie 管理、加密存储、文件导出
- **Web**：图表、动画、布局迭代快

### 关键实现

**会话固化**（这是最难的部分）

华为的 `access_token` 约 1 小时过期，网页端的 Cookie 也很快失效。项目通过：

1. 登录时抓取 `CASTGC` 等 SSO 票据（挂在 `/CAS` 和 `/UnifiedIDMPortal` 路径下，需按路径分别查询）
2. 每次启动注入 Cookie 到 `CookieManager`
3. 令牌过期时开一个 1×1 透明的隐藏 WebView 打开 TrainingCamp，**自动点「登录」** —— 设备已信任时华为直接放行，无需密码验证码
4. 拿到新 token 后写回本地
5. 自动续期只尝试一次（5 轮、25 秒超时、失败后本次会话不再自动重试）；需要人工时点右上角「点击登录」，登录页只预填已保存的账号密码，由用户点一下「登录」

> 关键坑：`evaluateJavascript` 的回调在**未挂载到窗口**的 WebView 上不会返回，必须 `addView` 到 `decorView`。

**凭据加密**

不使用 AndroidKeyStore（在无 GMS 环境不可靠），改为：

```
PBKDF2-HMAC-SHA1(12000, 设备指纹) → AES-256 密钥
AES/GCM/NoPadding + 随机 IV + 128bit tag
```

设备指纹来自 `MODEL|DEVICE|FINGERPRINT|packageName`，换设备无法解密。

> 注意：设备指纹**不能**包含 `versionName`。旧版本曾把它拼进去，导致每次升级后
> 已保存的密码都解不开；新版本会在首次读取时自动尝试用旧因子解密并迁移。

---

## 构建

### 环境要求

- JDK 21（编译用 `--release 8` 兼容）
- Android SDK：`android.jar` (API 23+)、build-tools（aapt2 / d8 / zipalign / apksigner）
- 无需 Gradle

### 一键构建

```bash
./build.sh
```

流程：

```
aapt2 compile  →  aapt2 link（生成 R.java）
    →  javac  →  d8（dex）
    →  zip 注入 dex  →  zipalign  →  apksigner 签名
```

输出：`build/Tricy-Health.apk`

### 手动构建

```bash
AJ=/path/to/android.jar
BT=/path/to/build-tools/29.0.3

# 1. 资源
$BT/aapt2 compile --dir res -o build/res.zip
$BT/aapt2 link -o build/base.apk -I $AJ --manifest AndroidManifest.xml \
  --java build/gen -A assets --auto-add-overlay build/res.zip

# 2. 编译
javac -nowarn -encoding UTF-8 -source 8 -target 8 -bootclasspath $AJ \
  -d build/obj $(find src build/gen -name "*.java")

# 3. dex
java -cp $BT/lib/d8.jar com.android.tools.r8.D8 --release --lib $AJ \
  --min-api 21 --output build/dex $(find build/obj -name "*.class")

# 4. 打包 + 签名
# （见 build.sh）
```

---

## 测试

项目带 **1328 项断言**，覆盖算法、渲染、数据解析、加密、会话逻辑。

```bash
# Web 层（jsdom 环境）
node test_chart.js       # 216 项  图表渲染
node test_score.js       # 56 项   评分算法
node test_ui.js          # 305 项  界面与代码一致性
node test_integration.js # 89 项   端到端流程
node test_realdata.js    # 166 项  真实数据格式
node test_readiness.js   # 62 项   准备度分解
# …等 17 个测试文件

# Java 层
java -cp test:build/obj:lib/json.jar com.tricy.health.CredTest       # 12 项 加密
java -cp test:build/obj:lib/json.jar com.tricy.health.SessionTest    # 3 项  会话
java -cp test:build/obj:lib/json.jar com.tricy.health.WeatherTest    # 26 项 天气
# …等 7 个测试类
```

一次跑完：

```bash
echo "node test_{chart,score,app,integration,realdata,nap,store,ui,plan,fit,chat,digest,datactx,newdata,refresh,aipage,readiness}.js"
```

---

## 数据来源与限制

### 能拿到的

| 类别 | 字段 |
|---|---|
| 睡眠 | 总时长、深/浅/REM/清醒、效率、夜醒次数、入睡耗时、华为睡眠评分 |
| 心率 | 静息心率、心率区间、单次运动心率曲线 |
| HRV | 夜间平均 HRV（RMSSD） |
| 压力 | 全天压力统计 |
| 运动 | 类型、时长、距离、配速、卡路里、心率、GPS 轨迹、功率 |
| 体能 | 跑力值、训练状态、最大摄氧量 |

### 拿不到的（已核实）

- 年龄 / 性别 / 身高（需手动填）
- 血氧、体温、ECG
- 睡眠呼吸率
- **全天步数 / 热量 / 距离**——华为网页端没有这类接口，只能从运动记录汇总

### 接口要点

| 数据 | 端点 |
|---|---|
| `instantaneous.*` | `sampleSet/periodStatistics:calculate` |
| `continuous.*` / 睡眠 | `healthRecords/periodStatistics:calculate` |

时间单位不一致：活动 `startTime` 是毫秒，睡眠 `startTime` 是纳秒。

---

## 项目结构

```
tricy-health-app/
├── src/com/tricy/health/
│   ├── MainActivity.java      WebView 宿主 + JS Bridge
│   ├── LoginActivity.java     内置登录页 + 自动预填（不自动提交）
│   ├── Api.java               华为云 API 客户端
│   ├── SessionStore.java      会话固化（Cookie/Token）
│   ├── CredentialStore.java   AES-GCM 凭据加密
│   ├── FitExport.java         FIT 文件生成
│   ├── Weather.java           天气双源
│   ├── AiJson.java            AI 响应解析
│   ├── AiBody.java            请求体构造
│   └── Logger.java            调试日志
├── assets/www/
│   ├── index.html
│   ├── app.js                 主逻辑（约 4700 行）
│   ├── score.js               评分算法
│   ├── chart.js               SVG 图表
│   ├── plan.js                训练计划
│   ├── kb.js                  跑步知识库
│   ├── icons.js               旧版图标（已弃用）
│   ├── style.css
│   └── icons/*.png            Fluent Emoji 运动图标
├── res/                       图标、主题、字符串
├── test/                      Java 单元测试
├── test_*.js                  Web 层测试
├── AndroidManifest.xml
└── build.sh                   构建脚本
```

---

## 致谢

本项目的接口逆向与登录态方案，建立在两个优秀开源项目的实践基础上。没有它们，
我不可能这么快搞清楚华为网页端的认证链路。

### [astrbot_plugin_Tricy_huawei_health](https://github.com/HuangGuaKnn/astrbot_plugin_Tricy_huawei_health)

> 华为运动健康 · AstrBot 插件（MIT）
> 把华为运动健康网页端的睡眠 / 静息心率 / HRV / 运动记录 / 跑力数据接进 AstrBot

**本项目借鉴的关键经验**（来自其 `hw_auth.py` 的实机验证注释）：

- 华为登录态的核心是 **session cookie（CASTGC 等），关浏览器即失效**，必须每次注入
- `CASTGC` 需要按 `/CAS` 和 `/UnifiedIDMPortal` **两个路径各存一条**
- 完整 Cookie 清单：`CASTGC`、`sid`、`hwid_cas_sid`、`HuaweiID_CAS_ISCASLOGIN`、`CASLOGINSITE`、`LOGINACCSITE`
- **设备被信任时点「登录」即放行，无二次验证**——这是本项目自动续期的理论基础

我的 `SessionStore.java` 里的 `CASTGC_PATHS`、`COOKIE_URLS`、以及隐藏 WebView 自动点击登录的思路，都直接源自这个项目。

### [Huawei Training Camp MCP](https://github.com/trickydeath/hw-mcp)

> 华为运动健康 MCP Server（MIT）
> 把华为运动健康数据接入 Claude、Cherry Studio 等 AI 客户端

**本项目借鉴的关键经验**：

- **接口族区分**：`instantaneous.*` 走 `sampleSet/periodStatistics:calculate`，
  `continuous.*` 与睡眠记录走 `healthRecords/periodStatistics:calculate`
- **时间单位不一致**：活动 `startTime` 为毫秒，睡眠记录为纳秒
- 运动详情的数据结构：`activitySummary.dataSummary[]` 按 `dataTypeName` 分组，
  采样在 `details[]` / `detailData[]` 的 `samplePoints[]`
- 安全边界原则：不绕过验证码与二次验证，只使用用户本人正常登录产生的凭据

我的 `Api.java` 里两套端点的分流、时间戳换算逻辑，来自对它的代码与文档的研读。

### 其他

- **[Microsoft Fluent Emoji](https://github.com/microsoft/fluentui-emoji)** — 高清运动图标（MIT），共 12 个
- **华为运动健康网页端** — 数据来源

> 以上两个项目均为 MIT 协议。本项目的实现是独立编写的 Java/JavaScript 代码，
> 未直接复制其源码，但算法思路与接口约定受益于它们的公开记录。

---

## 免责声明

本项目仅供**个人学习与自用**：

- 不是华为官方产品，未经华为授权
- 使用非公开接口，华为随时可能变更导致失效
- 请勿用于商业用途或大规模分发
- 账号密码仅加密存于本机，但**任何本地存储都无法 100% 安全**，请自行评估风险

使用本项目的风险由使用者自行承担。

---

## License

MIT
