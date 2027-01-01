/* eslint-disable */
/**
 * 由 scripts/sync-provider-catalog.mjs 从 models.dev 生成，**请勿手改**。
 *
 * 要增删厂商或调整 Base URL，改那个脚本里的 CURATED 清单后重新生成：
 *   node scripts/sync-provider-catalog.mjs
 *
 * 上游：https://models.dev （opencode 团队维护，MIT）
 * 快照时间由 git 记录，不写进文件 —— 否则每次重新生成都会产生无谓的 diff。
 */
import type { CatalogEntry } from '../../shared/aiProvider'

export const GENERATED_CATALOG: readonly CatalogEntry[] = Object.freeze([
  {
    "id": "ollama",
    "displayName": "Ollama",
    "group": "local",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "http://localhost:11434/v1",
    "requiresApiKey": false,
    "hasLogo": true,
    "models": []
  },
  {
    "id": "lmstudio",
    "displayName": "LMStudio",
    "group": "local",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "http://localhost:1234/v1",
    "apiKeyUrl": "https://lmstudio.ai/models",
    "requiresApiKey": false,
    "defaultEnvVar": "LMSTUDIO_API_KEY",
    "hasLogo": true,
    "models": []
  },
  {
    "id": "llamacpp",
    "displayName": "llama.cpp",
    "group": "local",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "http://localhost:8080/v1",
    "requiresApiKey": false,
    "hasLogo": true,
    "models": []
  },
  {
    "id": "chatgpt",
    "displayName": "Codex",
    "group": "subscription",
    "kind": "chat",
    "protocol": "openai-codex-responses",
    "baseUrl": "https://chatgpt.com/backend-api/codex",
    "apiKeyUrl": "https://developers.openai.com/codex/auth",
    "requiresApiKey": true,
    "hasLogo": true,
    "supportsOAuth": true,
    "models": [
      {
        "id": "gpt-6.2-sol",
        "displayName": "GPT-6.2 Sol",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "off": null,
          "minimal": null,
          "xhigh": "xhigh",
          "max": "max"
        },
        "contextWindow": 272000,
        "maxOutputTokens": 128000
      },
      {
        "id": "gpt-6.2-astra",
        "displayName": "GPT-6.2 Astra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "off": null,
          "minimal": null,
          "xhigh": "xhigh",
          "max": "max"
        },
        "contextWindow": 272000,
        "maxOutputTokens": 128000
      },
      {
        "id": "gpt-6.1-terra",
        "displayName": "GPT-6.1 Terra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "minimal": null,
          "xhigh": "xhigh",
          "max": "max"
        },
        "contextWindow": 272000,
        "maxOutputTokens": 128000
      },
      {
        "id": "gpt-6.1-sol",
        "displayName": "GPT-6.1 Sol",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "off": null,
          "minimal": null,
          "xhigh": "xhigh",
          "max": "max"
        },
        "contextWindow": 272000,
        "maxOutputTokens": 128000
      },
      {
        "id": "gpt-6-luna",
        "displayName": "GPT-6 Luna",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "minimal": null,
          "xhigh": "xhigh",
          "max": "max"
        },
        "contextWindow": 272000,
        "maxOutputTokens": 128000
      },
      {
        "id": "gpt-6-astra",
        "displayName": "GPT-6 Astra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "minimal": null,
          "xhigh": "xhigh",
          "max": "max"
        },
        "contextWindow": 272000,
        "maxOutputTokens": 128000
      }
    ]
  },
  {
    "id": "kimi-code",
    "displayName": "Kimi Code（会员）",
    "group": "subscription",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.kimi.com/coding/v1",
    "apiKeyUrl": "https://www.kimi.com/code/docs/en/kimi-code/models.html",
    "requiresApiKey": true,
    "defaultEnvVar": "KIMI_API_KEY",
    "hasLogo": true,
    "supportsOAuth": true,
    "models": [
      {
        "id": "k3.1-pro-highspeed",
        "displayName": "Kimi K3.1 Pro Highspeed",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576
      },
      {
        "id": "k3.1-pro",
        "displayName": "Kimi K3.1 Pro",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576
      },
      {
        "id": "kimi-for-coding",
        "displayName": "Kimi K2.8 Preview",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 32768
      },
      {
        "id": "k3-256k",
        "displayName": "Kimi K3-256K",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 262144
      },
      {
        "id": "k3",
        "displayName": "Kimi K3",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576
      },
      {
        "id": "kimi-for-coding-highspeed",
        "displayName": "Kimi For Coding HighSpeed",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 32768
      }
    ]
  },
  {
    "id": "xiaomi-token-plan",
    "displayName": "小米 MiMo Token Plan",
    "group": "subscription",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://token-plan-cn.xiaomimimo.com/v1",
    "apiKeyUrl": "https://platform.xiaomimimo.com/token-plan",
    "requiresApiKey": true,
    "defaultEnvVar": "XIAOMI_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "mimo-v2.6-pro",
        "displayName": "MiMo-V2.6-Pro",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072
      },
      {
        "id": "mimo-v2.6-flash",
        "displayName": "MiMo-V2.6-Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072
      }
    ]
  },
  {
    "id": "alibaba-token-plan",
    "displayName": "阿里云百炼 Token Plan",
    "group": "subscription",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
    "apiKeyUrl": "https://bailian.console.aliyun.com/?tab=model#/api-key",
    "requiresApiKey": true,
    "defaultEnvVar": "ALIBABA_TOKEN_PLAN_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "deepseek-v4.1-flash-1017",
        "displayName": "DeepSeek V4.1 Flash 1017",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000
      },
      {
        "id": "deepseek-v4.1-flash",
        "displayName": "DeepSeek V4.1 Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000
      },
      {
        "id": "qwen3.8-flash",
        "displayName": "Qwen3.8 Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072
      },
      {
        "id": "glm-5.3",
        "displayName": "GLM-5.3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072
      },
      {
        "id": "deepseek-v4-pro-0813",
        "displayName": "DeepSeek V4 Pro 0813",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000
      },
      {
        "id": "qwen3.8-max",
        "displayName": "Qwen3.8 Max",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072
      },
      {
        "id": "deepseek-v4-flash-0731",
        "displayName": "DeepSeek V4 Flash 0731",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000
      },
      {
        "id": "glm-5.2",
        "displayName": "GLM-5.2",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072
      },
      {
        "id": "kimi-k2.7-code",
        "displayName": "Kimi K2.7 Code",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 262144
      },
      {
        "id": "qwen3.7-plus",
        "displayName": "Qwen3.7 Plus",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 65536
      },
      {
        "id": "qwen3.7-max",
        "displayName": "Qwen3.7 Max",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072
      },
      {
        "id": "qwen3.6-flash",
        "displayName": "Qwen3.6 Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 65536
      }
    ]
  },
  {
    "id": "alibaba-coding-plan",
    "displayName": "阿里云百炼 Coding Plan",
    "group": "subscription",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://coding.dashscope.aliyuncs.com/v1",
    "apiKeyUrl": "https://bailian.console.aliyun.com/?tab=model#/api-key",
    "requiresApiKey": true,
    "defaultEnvVar": "ALIBABA_CODING_PLAN_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "qwen3.7-plus",
        "displayName": "Qwen3.7 Plus",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 64000
      },
      {
        "id": "qwen3.6-plus",
        "displayName": "Qwen3.6 Plus",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 65536
      },
      {
        "id": "qwen3.5-plus",
        "displayName": "Qwen3.5 Plus",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 65536
      },
      {
        "id": "MiniMax-M2.5",
        "displayName": "MiniMax-M2.5",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 196608,
        "maxOutputTokens": 24576
      },
      {
        "id": "glm-5",
        "displayName": "GLM-5",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 202752,
        "maxOutputTokens": 16384
      },
      {
        "id": "kimi-k2.5",
        "displayName": "Kimi K2.5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 32768
      }
    ]
  },
  {
    "id": "zhipuai-coding-plan",
    "displayName": "智谱 GLM Coding Plan",
    "group": "subscription",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://open.bigmodel.cn/api/coding/paas/v4",
    "apiKeyUrl": "https://bigmodel.cn/usercenter/proj-mgmt/apikeys",
    "requiresApiKey": true,
    "defaultEnvVar": "ZHIPU_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "glm-5.4",
        "displayName": "GLM-5.4",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072
      },
      {
        "id": "glm-5.3-flash",
        "displayName": "GLM-5.3-Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072
      },
      {
        "id": "glm-5.3",
        "displayName": "GLM-5.3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072
      },
      {
        "id": "glm-5.3-highspeed",
        "displayName": "GLM-5.3 Highspeed",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072
      }
    ]
  },
  {
    "id": "volcengine-coding-plan",
    "displayName": "火山方舟 Coding Plan",
    "group": "subscription",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://ark.cn-beijing.volces.com/api/coding/v3",
    "apiKeyUrl": "https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey",
    "requiresApiKey": true,
    "defaultEnvVar": "ARK_CODING_PLAN_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "kimi-k3.1-pro",
        "displayName": "Kimi K3.1 Pro",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576
      },
      {
        "id": "doubao-seed-2.1-lite",
        "displayName": "Seed 2.1 Lite",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1024000,
        "maxOutputTokens": 256000
      },
      {
        "id": "kimi-k2.8-preview",
        "displayName": "Kimi K2.8 Preview",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 32768
      },
      {
        "id": "deepseek-v4.1-flash",
        "displayName": "DeepSeek V4.1 Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000
      },
      {
        "id": "deepseek-v4.1-flash-economy",
        "displayName": "DeepSeek V4.1 Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000
      },
      {
        "id": "glm-5.3-flash",
        "displayName": "GLM-5.3-Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072
      },
      {
        "id": "glm-5.3",
        "displayName": "GLM-5.3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072
      },
      {
        "id": "kimi-k3",
        "displayName": "Kimi K3",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576
      },
      {
        "id": "doubao-seed-2.1-pro",
        "displayName": "Seed 2.1 Pro",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1024000,
        "maxOutputTokens": 256000
      },
      {
        "id": "doubao-seed-evolving",
        "displayName": "Seed Evolving",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1024000,
        "maxOutputTokens": 256000
      },
      {
        "id": "deepseek-v4-flash",
        "displayName": "DeepSeek V4 Flash",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000
      },
      {
        "id": "deepseek-v4-pro",
        "displayName": "DeepSeek V4 Pro",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000
      }
    ]
  },
  {
    "id": "tencent-coding-plan",
    "displayName": "腾讯云 Coding Plan",
    "group": "subscription",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.lkeap.cloud.tencent.com/coding/v3",
    "apiKeyUrl": "https://console.cloud.tencent.com/lkeap/api",
    "requiresApiKey": true,
    "defaultEnvVar": "TENCENT_CODING_PLAN_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "tc-code-latest",
        "displayName": "Auto",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": false,
        "contextWindow": 131072,
        "maxOutputTokens": 16384
      }
    ]
  },
  {
    "id": "tencent-token-plan",
    "displayName": "腾讯云 Token Plan",
    "group": "subscription",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.lkeap.cloud.tencent.com/plan/v3",
    "apiKeyUrl": "https://console.cloud.tencent.com/lkeap/api",
    "requiresApiKey": true,
    "defaultEnvVar": "TENCENT_TOKEN_PLAN_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "hy4",
        "displayName": "Hy4",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.834,
          "output": 2.501
        }
      },
      {
        "id": "deepseek/deepseek-flash",
        "displayName": "DeepSeek V4.1 Flash 1017",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.15013085,
          "output": 0.60052342
        }
      },
      {
        "id": "mimo-v2.6-flash",
        "displayName": "MiMo-V2.6-Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.15013085,
          "output": 0.30026171
        }
      },
      {
        "id": "hy4-preview",
        "displayName": "Hy4 preview",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1024000,
        "maxOutputTokens": 64000,
        "cost": {
          "input": 0.90078512,
          "output": 2.70235537
        }
      },
      {
        "id": "glm-5.3-flash",
        "displayName": "GLM-5.3-Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.12010468,
          "output": 0.42036639
        }
      },
      {
        "id": "glm-5-3",
        "displayName": "GLM-5.3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 1.20104683,
          "output": 4.20366391
        }
      },
      {
        "id": "glm-5.3",
        "displayName": "GLM-5.3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 1.20104683,
          "output": 4.20366391
        }
      },
      {
        "id": "deepseek/deepseek-v4-pro",
        "displayName": "DeepSeek V4 Pro 0813",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000
      },
      {
        "id": "kimi-k3",
        "displayName": "Kimi K3",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 3.00261708,
          "output": 15.01308541
        }
      },
      {
        "id": "hy3",
        "displayName": "Hy3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 256000,
        "maxOutputTokens": 128000
      },
      {
        "id": "glm-5.2",
        "displayName": "GLM-5.2",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072
      },
      {
        "id": "glm-5-2",
        "displayName": "GLM-5.2",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072
      }
    ]
  },
  {
    "id": "minimax-token-plan",
    "displayName": "MiniMax Token Plan",
    "group": "subscription",
    "kind": "chat",
    "protocol": "anthropic-messages",
    "baseUrl": "https://api.minimax.cn/anthropic",
    "apiKeyUrl": "https://platform.minimaxi.com/user-center/basic-information/interface-key",
    "requiresApiKey": true,
    "defaultEnvVar": "MINIMAX_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "MiniMax-M3.1-Flash",
        "displayName": "MiniMax-M3.1-Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 524288
      },
      {
        "id": "MiniMax-M3",
        "displayName": "MiniMax-M3",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 524288
      }
    ]
  },
  {
    "id": "stepfun-step-plan",
    "displayName": "阶跃星辰 Step Plan",
    "group": "subscription",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.stepfun.com/step_plan/v1",
    "apiKeyUrl": "https://platform.stepfun.com/interface-key",
    "requiresApiKey": true,
    "defaultEnvVar": "STEPFUN_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "step-5-preview",
        "displayName": "Step 5 Preview",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 65536
      },
      {
        "id": "step-router-v1",
        "displayName": "Step Router v1",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": false,
        "contextWindow": 256000,
        "maxOutputTokens": 256000
      },
      {
        "id": "step-3.7-flash",
        "displayName": "Step 3.7 Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 256000,
        "maxOutputTokens": 256000
      },
      {
        "id": "step-3.5-flash-2603",
        "displayName": "Step 3.5 Flash 2603",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 256000,
        "maxOutputTokens": 256000
      },
      {
        "id": "step-3.5-flash",
        "displayName": "Step 3.5 Flash",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 256000,
        "maxOutputTokens": 256000
      }
    ]
  },
  {
    "id": "opencode-go",
    "displayName": "OpenCode Go",
    "group": "subscription",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://opencode.ai/zen/go/v1",
    "apiKeyUrl": "https://opencode.ai/auth",
    "requiresApiKey": true,
    "defaultEnvVar": "OPENCODE_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "kimi-k3.2-flash",
        "displayName": "Kimi K3.2 Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "glm-5.3-fast",
        "displayName": "GLM-5.3 Fast",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 2.8,
          "output": 8.8
        }
      },
      {
        "id": "kimi-k3.1-pro-fast",
        "displayName": "Kimi K3.1 Pro Fast",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 4,
          "output": 20
        }
      },
      {
        "id": "deepseek-v4.1-flash-fast",
        "displayName": "DeepSeek V4.1 Flash 1214 Fast",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "deepseek-v4.1-flash",
        "displayName": "DeepSeek V4.1 Flash 1214",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.15,
          "output": 0.6
        }
      },
      {
        "id": "glm-5.4",
        "displayName": "GLM-5.4",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 1.4,
          "output": 4.4
        }
      },
      {
        "id": "minimax-m4",
        "displayName": "MiniMax M4",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 0.8,
          "output": 3.1
        }
      },
      {
        "id": "beam-contributor",
        "displayName": "Beam Contributor",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072
      },
      {
        "id": "step-5",
        "displayName": "Step 5",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 1,
          "output": 2.7
        }
      },
      {
        "id": "hy4-flash",
        "displayName": "Hy4.1 flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.07,
          "output": 0.281
        }
      },
      {
        "id": "hy4",
        "displayName": "Hy4",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.834,
          "output": 2.501
        }
      },
      {
        "id": "longcat-2.5",
        "displayName": "LongCat-2.5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      }
    ]
  },
  {
    "id": "codebuddy",
    "displayName": "CodeBuddy / WorkBuddy",
    "group": "subscription",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://copilot.tencent.com/v2",
    "apiKeyUrl": "https://www.codebuddy.cn",
    "requiresApiKey": true,
    "hasLogo": true,
    "supportsOAuth": true,
    "models": [
      {
        "id": "hy4-preview",
        "displayName": "Hy4 Preview",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 64000
      },
      {
        "id": "glm-5.3-flash",
        "displayName": "GLM-5.3 Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 64000
      },
      {
        "id": "glm-5.3",
        "displayName": "GLM-5.3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 64000
      },
      {
        "id": "hy3",
        "displayName": "Hy3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 64000
      },
      {
        "id": "glm-5.2",
        "displayName": "GLM-5.2",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 64000
      },
      {
        "id": "minimax-m3",
        "displayName": "MiniMax M3",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 204800,
        "maxOutputTokens": 64000
      },
      {
        "id": "deepseek-v4-pro",
        "displayName": "DeepSeek V4 Pro",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 64000
      },
      {
        "id": "deepseek-v4-flash",
        "displayName": "DeepSeek V4 Flash",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 64000
      },
      {
        "id": "kimi-k2.6",
        "displayName": "Kimi K2.6",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 64000
      },
      {
        "id": "glm-5.1",
        "displayName": "GLM-5.1",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 200000,
        "maxOutputTokens": 64000
      },
      {
        "id": "glm-5v-turbo",
        "displayName": "GLM-5V Turbo",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 200000,
        "maxOutputTokens": 64000
      },
      {
        "id": "minimax-m2.7",
        "displayName": "MiniMax M2.7",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 204800,
        "maxOutputTokens": 64000
      }
    ]
  },
  {
    "id": "zcode",
    "displayName": "ZCode Coding Plan",
    "group": "subscription",
    "kind": "chat",
    "protocol": "anthropic-messages",
    "baseUrl": "https://zcode.z.ai/api/v1/zcode-plan/anthropic",
    "apiKeyUrl": "https://zcode.z.ai",
    "requiresApiKey": true,
    "hasLogo": true,
    "supportsOAuth": true,
    "models": [
      {
        "id": "GLM-5.2",
        "displayName": "GLM-5.2",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072
      }
    ]
  },
  {
    "id": "openai-image",
    "displayName": "OpenAI GPT Image",
    "group": "image",
    "kind": "image",
    "protocol": "openai-responses",
    "baseUrl": "https://api.openai.com/v1",
    "apiKeyUrl": "https://platform.openai.com/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "OPENAI_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "gpt-image-2",
        "displayName": "GPT Image 2",
        "imageApi": "gpt-images"
      }
    ]
  },
  {
    "id": "chatgpt-image",
    "displayName": "Codex 生图（ChatGPT 订阅）",
    "group": "image",
    "kind": "image",
    "protocol": "openai-codex-responses",
    "baseUrl": "https://chatgpt.com/backend-api/codex",
    "apiKeyUrl": "https://developers.openai.com/codex/auth",
    "requiresApiKey": true,
    "hasLogo": true,
    "supportsOAuth": true,
    "oauthProvider": "chatgpt",
    "models": [
      {
        "id": "gpt-6-luna",
        "displayName": "GPT Image（经 GPT-6 Luna 调用）",
        "imageApi": "codex-images"
      }
    ]
  },
  {
    "id": "google-image",
    "displayName": "Google Nano Banana",
    "group": "image",
    "kind": "image",
    "protocol": "openai-completions",
    "baseUrl": "https://generativelanguage.googleapis.com/v1beta",
    "apiKeyUrl": "https://aistudio.google.com/apikey",
    "requiresApiKey": true,
    "defaultEnvVar": "GEMINI_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "gemini-3.1-flash-image",
        "displayName": "Nano Banana 2",
        "imageApi": "gemini-images"
      },
      {
        "id": "gemini-3.1-flash-lite-image",
        "displayName": "Nano Banana 2 Lite（仅 1K）",
        "imageApi": "gemini-images"
      },
      {
        "id": "gemini-3-pro-image",
        "displayName": "Nano Banana Pro",
        "imageApi": "gemini-images"
      }
    ]
  },
  {
    "id": "xai-image",
    "displayName": "xAI Grok Imagine",
    "group": "image",
    "kind": "image",
    "protocol": "openai-completions",
    "baseUrl": "https://api.x.ai/v1",
    "apiKeyUrl": "https://console.x.ai/team/default/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "XAI_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "grok-imagine-image-2.0",
        "displayName": "Grok Imagine Image 2.0",
        "imageApi": "grok-images"
      },
      {
        "id": "grok-imagine-image-quality",
        "displayName": "Grok Imagine Image Quality",
        "imageApi": "grok-images"
      }
    ]
  },
  {
    "id": "ark-seedream",
    "displayName": "火山方舟 Seedream（豆包）",
    "group": "image",
    "kind": "image",
    "protocol": "openai-completions",
    "baseUrl": "https://ark.cn-beijing.volces.com/api/v3",
    "apiKeyUrl": "https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey",
    "requiresApiKey": true,
    "defaultEnvVar": "ARK_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "doubao-seedream-5-5-261028",
        "displayName": "Seedream 5.5",
        "imageApi": "ark-images"
      },
      {
        "id": "doubao-seedream-5-0-pro-260628",
        "displayName": "Seedream 5.0 Pro",
        "imageApi": "ark-images"
      },
      {
        "id": "doubao-seedream-5-0-flash-260915",
        "displayName": "Seedream 5.0 Flash",
        "imageApi": "ark-images"
      },
      {
        "id": "doubao-seedream-4-5-251128",
        "displayName": "Seedream 4.5",
        "imageApi": "ark-images"
      },
      {
        "id": "doubao-seedream-4-0-250828",
        "displayName": "Seedream 4.0",
        "imageApi": "ark-images"
      }
    ]
  },
  {
    "id": "siliconflow-image",
    "displayName": "硅基流动 SiliconFlow（生图）",
    "group": "image",
    "kind": "image",
    "protocol": "openai-completions",
    "baseUrl": "https://api.siliconflow.cn/v1",
    "apiKeyUrl": "https://cloud.siliconflow.cn/account/ak",
    "requiresApiKey": true,
    "defaultEnvVar": "SILICONFLOW_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "Qwen/Qwen-Image",
        "displayName": "Qwen Image",
        "imageApi": "siliconflow-images"
      },
      {
        "id": "Qwen/Qwen-Image-Edit-2509",
        "displayName": "Qwen Image Edit",
        "imageApi": "siliconflow-images"
      },
      {
        "id": "Kwai-Kolors/Kolors",
        "displayName": "Kolors 可图",
        "imageApi": "siliconflow-images"
      }
    ]
  },
  {
    "id": "zhipuai-image",
    "displayName": "智谱 CogView",
    "group": "image",
    "kind": "image",
    "protocol": "openai-completions",
    "baseUrl": "https://open.bigmodel.cn/api/paas/v4",
    "apiKeyUrl": "https://bigmodel.cn/usercenter/proj-mgmt/apikeys",
    "requiresApiKey": true,
    "defaultEnvVar": "ZHIPUAI_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "cogview-4",
        "displayName": "CogView-4",
        "imageApi": "openai-images"
      },
      {
        "id": "cogview-4-250304",
        "displayName": "CogView-4 (250304)",
        "imageApi": "openai-images"
      },
      {
        "id": "cogview-3-flash",
        "displayName": "CogView-3 Flash（免费）",
        "imageApi": "openai-images"
      }
    ]
  },
  {
    "id": "togetherai-image",
    "displayName": "Together AI（FLUX）",
    "group": "image",
    "kind": "image",
    "protocol": "openai-completions",
    "baseUrl": "https://api.together.xyz/v1",
    "apiKeyUrl": "https://api.together.xyz/settings/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "TOGETHER_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "black-forest-labs/FLUX.1-schnell-Free",
        "displayName": "FLUX.1 schnell（免费）",
        "imageApi": "openai-images"
      },
      {
        "id": "black-forest-labs/FLUX.1-schnell",
        "displayName": "FLUX.1 schnell",
        "imageApi": "openai-images"
      },
      {
        "id": "black-forest-labs/FLUX.1-dev",
        "displayName": "FLUX.1 dev",
        "imageApi": "openai-images"
      }
    ]
  },
  {
    "id": "minimax-image",
    "displayName": "MiniMax 海螺生图",
    "group": "image",
    "kind": "image",
    "protocol": "openai-completions",
    "baseUrl": "https://api.minimaxi.com/v1",
    "apiKeyUrl": "https://platform.minimaxi.com/user-center/basic-information/interface-key",
    "requiresApiKey": true,
    "defaultEnvVar": "MINIMAX_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "image-01",
        "displayName": "Image-01",
        "imageApi": "minimax-images"
      },
      {
        "id": "image-01-live",
        "displayName": "Image-01 Live（插画风，仅比例档）",
        "imageApi": "minimax-images"
      }
    ]
  },
  {
    "id": "ollama-embedding",
    "displayName": "Ollama（本机向量化）",
    "group": "embedding",
    "kind": "embedding",
    "protocol": "openai-completions",
    "baseUrl": "http://localhost:11434/v1",
    "apiKeyUrl": "https://ollama.com/search?c=embedding",
    "requiresApiKey": false,
    "hasLogo": true,
    "models": [
      {
        "id": "bge-m3",
        "displayName": "BGE-M3（多语言，中文推荐）",
        "embeddingApi": "openai-embeddings",
        "embeddingDimensions": 1024
      },
      {
        "id": "nomic-embed-text",
        "displayName": "nomic-embed-text（英文，最轻）",
        "embeddingApi": "openai-embeddings",
        "embeddingDimensions": 768
      },
      {
        "id": "mxbai-embed-large",
        "displayName": "mxbai-embed-large",
        "embeddingApi": "openai-embeddings",
        "embeddingDimensions": 1024
      },
      {
        "id": "qwen3-embedding",
        "displayName": "Qwen3 Embedding",
        "embeddingApi": "openai-embeddings",
        "embeddingDimensions": 1024
      }
    ]
  },
  {
    "id": "jina",
    "displayName": "Jina AI（向量化）",
    "group": "embedding",
    "kind": "embedding",
    "protocol": "openai-completions",
    "baseUrl": "https://api.jina.ai/v1",
    "apiKeyUrl": "https://jina.ai/api-dashboard/key-manager",
    "requiresApiKey": true,
    "defaultEnvVar": "JINA_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "jina-embeddings-v4",
        "displayName": "Jina Embeddings v4（多模态）",
        "embeddingApi": "jina-embeddings",
        "embeddingDimensions": 2048
      },
      {
        "id": "jina-embeddings-v3",
        "displayName": "Jina Embeddings v3（多语言）",
        "embeddingApi": "jina-embeddings",
        "embeddingDimensions": 1024
      },
      {
        "id": "jina-clip-v2",
        "displayName": "Jina CLIP v2（图文）",
        "embeddingApi": "jina-embeddings",
        "embeddingDimensions": 1024
      }
    ]
  },
  {
    "id": "builtin-browser",
    "displayName": "内置浏览器（免配置）",
    "group": "search",
    "kind": "search",
    "protocol": "openai-completions",
    "baseUrl": "",
    "apiKeyUrl": "https://github.com/unreal-box/unreal-box",
    "requiresApiKey": false,
    "hasLogo": false,
    "models": [
      {
        "id": "duckduckgo",
        "displayName": "DuckDuckGo（推荐）"
      },
      {
        "id": "bing",
        "displayName": "Bing"
      }
    ]
  },
  {
    "id": "searxng",
    "displayName": "SearXNG（自建）",
    "group": "search",
    "kind": "search",
    "protocol": "openai-completions",
    "baseUrl": "",
    "apiKeyUrl": "https://docs.searxng.org/admin/settings/settings_search.html",
    "requiresApiKey": false,
    "hasLogo": false,
    "models": [
      {
        "id": "web-search",
        "displayName": "网页检索（用实例自己的引擎配置）"
      }
    ]
  },
  {
    "id": "jina-search",
    "displayName": "Jina AI（网页检索）",
    "group": "search",
    "kind": "search",
    "protocol": "openai-completions",
    "baseUrl": "https://s.jina.ai",
    "apiKeyUrl": "https://jina.ai/api-dashboard/key-manager",
    "requiresApiKey": true,
    "defaultEnvVar": "JINA_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "s.jina.ai",
        "displayName": "网页搜索（s.jina.ai）"
      }
    ]
  },
  {
    "id": "deepseek-search",
    "displayName": "DeepSeek（网页检索）",
    "group": "search",
    "kind": "search",
    "protocol": "openai-completions",
    "baseUrl": "https://api.deepseek.com",
    "apiKeyUrl": "https://platform.deepseek.com/api_keys",
    "requiresApiKey": true,
    "defaultEnvVar": "DEEPSEEK_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "search",
        "displayName": "网页搜索（/v1/tools/search）"
      }
    ]
  },
  {
    "id": "typesafe",
    "displayName": "TypeSafe（结构化判定）",
    "group": "judge",
    "kind": "judge",
    "protocol": "openai-completions",
    "baseUrl": "https://api.typesafe.ai/v1",
    "apiKeyUrl": "https://console.typesafe.ai/",
    "requiresApiKey": true,
    "defaultEnvVar": "TYPESAFE_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "jev-latest",
        "displayName": "Jev（最新）"
      },
      {
        "id": "jev-preview",
        "displayName": "Jev Preview"
      },
      {
        "id": "jev-1.16.0",
        "displayName": "Jev 1.16.0"
      },
      {
        "id": "jev-1.14.0",
        "displayName": "Jev 1.14.0"
      },
      {
        "id": "jev-1.13.0",
        "displayName": "Jev 1.13（锁定版本）"
      }
    ]
  },
  {
    "id": "openai-embedding",
    "displayName": "OpenAI Embeddings",
    "group": "embedding",
    "kind": "embedding",
    "protocol": "openai-completions",
    "baseUrl": "https://api.openai.com/v1",
    "apiKeyUrl": "https://platform.openai.com/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "OPENAI_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "text-embedding-3-small",
        "displayName": "text-embedding-3-small（便宜）",
        "embeddingApi": "openai-embeddings",
        "embeddingDimensions": 1536
      },
      {
        "id": "text-embedding-3-large",
        "displayName": "text-embedding-3-large（更准）",
        "embeddingApi": "openai-embeddings",
        "embeddingDimensions": 3072
      }
    ]
  },
  {
    "id": "voyageai",
    "displayName": "Voyage AI（向量化）",
    "group": "embedding",
    "kind": "embedding",
    "protocol": "openai-completions",
    "baseUrl": "https://api.voyageai.com/v1",
    "apiKeyUrl": "https://dashboard.voyageai.com/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "VOYAGE_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "voyage-3.5",
        "displayName": "Voyage 3.5",
        "embeddingApi": "voyage-embeddings",
        "embeddingDimensions": 1024
      },
      {
        "id": "voyage-3.5-lite",
        "displayName": "Voyage 3.5 Lite",
        "embeddingApi": "voyage-embeddings",
        "embeddingDimensions": 1024
      },
      {
        "id": "voyage-code-3",
        "displayName": "Voyage Code 3（代码）",
        "embeddingApi": "voyage-embeddings",
        "embeddingDimensions": 1024
      }
    ]
  },
  {
    "id": "siliconflow-embedding",
    "displayName": "硅基流动 SiliconFlow（向量化）",
    "group": "embedding",
    "kind": "embedding",
    "protocol": "openai-completions",
    "baseUrl": "https://api.siliconflow.cn/v1",
    "apiKeyUrl": "https://cloud.siliconflow.cn/account/ak",
    "requiresApiKey": true,
    "defaultEnvVar": "SILICONFLOW_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "BAAI/bge-m3",
        "displayName": "BGE-M3（多语言）",
        "embeddingApi": "openai-embeddings",
        "embeddingDimensions": 1024
      },
      {
        "id": "Qwen/Qwen3-Embedding-8B",
        "displayName": "Qwen3 Embedding 8B",
        "embeddingApi": "openai-embeddings",
        "embeddingDimensions": 4096
      },
      {
        "id": "Qwen/Qwen3-Embedding-0.6B",
        "displayName": "Qwen3 Embedding 0.6B（便宜）",
        "embeddingApi": "openai-embeddings",
        "embeddingDimensions": 1024
      }
    ]
  },
  {
    "id": "alibaba-embedding",
    "displayName": "阿里云百炼（向量化）",
    "group": "embedding",
    "kind": "embedding",
    "protocol": "openai-completions",
    "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "apiKeyUrl": "https://bailian.console.aliyun.com/?apiKey=1",
    "requiresApiKey": true,
    "defaultEnvVar": "DASHSCOPE_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "text-embedding-v4",
        "displayName": "text-embedding-v4",
        "embeddingApi": "openai-embeddings",
        "embeddingDimensions": 1024
      },
      {
        "id": "text-embedding-v3",
        "displayName": "text-embedding-v3",
        "embeddingApi": "openai-embeddings",
        "embeddingDimensions": 1024
      }
    ]
  },
  {
    "id": "zhipuai-embedding",
    "displayName": "智谱 Embedding",
    "group": "embedding",
    "kind": "embedding",
    "protocol": "openai-completions",
    "baseUrl": "https://open.bigmodel.cn/api/paas/v4",
    "apiKeyUrl": "https://bigmodel.cn/usercenter/proj-mgmt/apikeys",
    "requiresApiKey": true,
    "defaultEnvVar": "ZHIPUAI_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "embedding-3",
        "displayName": "Embedding-3",
        "embeddingApi": "openai-embeddings",
        "embeddingDimensions": 2048
      },
      {
        "id": "embedding-2",
        "displayName": "Embedding-2",
        "embeddingApi": "openai-embeddings",
        "embeddingDimensions": 1024
      }
    ]
  },
  {
    "id": "hyper3d",
    "displayName": "Hyper3D Rodin",
    "group": "model3d",
    "kind": "model3d",
    "model3dApi": "rodin",
    "protocol": "openai-completions",
    "baseUrl": "https://api.hyper3d.com/api/v2",
    "apiKeyUrl": "https://hyper3d.ai/workspace/api-dashboard",
    "requiresApiKey": true,
    "defaultEnvVar": "HYPER3D_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "Gen-2",
        "displayName": "Rodin Gen-2"
      },
      {
        "id": "Gen-2.5-Medium",
        "displayName": "Rodin Gen-2.5 Medium"
      },
      {
        "id": "Gen-2.5-Low",
        "displayName": "Rodin Gen-2.5 Low（便宜）"
      }
    ]
  },
  {
    "id": "tripo",
    "displayName": "Tripo（VAST AI）",
    "group": "model3d",
    "kind": "model3d",
    "model3dApi": "tripo",
    "protocol": "openai-completions",
    "baseUrl": "https://openapi.tripo3d.ai/v3",
    "apiKeyUrl": "https://platform.tripo3d.ai/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "TRIPO_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "v3.1-20260211",
        "displayName": "Tripo v3.1（H 系列 · 高精度）"
      },
      {
        "id": "v3.0-20250812",
        "displayName": "Tripo v3.0（H 系列 · 稳定版）"
      },
      {
        "id": "P1-20260311",
        "displayName": "Tripo P1（P 系列 · 低面数干净拓扑）"
      }
    ]
  },
  {
    "id": "meshy",
    "displayName": "Meshy",
    "group": "model3d",
    "kind": "model3d",
    "model3dApi": "meshy",
    "protocol": "openai-completions",
    "baseUrl": "https://api.meshy.ai",
    "apiKeyUrl": "https://www.meshy.ai/api",
    "requiresApiKey": true,
    "defaultEnvVar": "MESHY_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "latest",
        "displayName": "Meshy 最新版（随官方更新）"
      },
      {
        "id": "meshy-7.5",
        "displayName": "Meshy 7.5"
      },
      {
        "id": "meshy-7.1",
        "displayName": "Meshy 7.1"
      },
      {
        "id": "meshy-6-lite",
        "displayName": "Meshy 6 Lite"
      }
    ]
  },
  {
    "id": "ark-seedance",
    "displayName": "火山方舟 Seedance（即梦）",
    "group": "video",
    "kind": "video",
    "videoApi": "ark-video",
    "protocol": "openai-completions",
    "baseUrl": "https://ark.cn-beijing.volces.com/api/v3",
    "apiKeyUrl": "https://www.volcengine.com/docs/82379/1520757",
    "requiresApiKey": true,
    "defaultEnvVar": "ARK_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "doubao-seedance-2-5-260628",
        "displayName": "Seedance 2.5（最高 1080p，全模态参考）"
      },
      {
        "id": "doubao-seedance-2-0-260128",
        "displayName": "Seedance 2.0"
      }
    ]
  },
  {
    "id": "minimax-video",
    "displayName": "MiniMax 海螺视频",
    "group": "video",
    "kind": "video",
    "videoApi": "minimax-video",
    "protocol": "openai-completions",
    "baseUrl": "https://api.minimaxi.com/v2",
    "apiKeyUrl": "https://platform.minimax.io/docs/api-reference/video-generation-v2-create",
    "requiresApiKey": true,
    "defaultEnvVar": "MINIMAX_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "MiniMax-H3",
        "displayName": "MiniMax H3（768P / 2K，支持参考视频）"
      },
      {
        "id": "MiniMax-H3-Max",
        "displayName": "MiniMax H3 Max（快，480P / 768P）"
      }
    ]
  },
  {
    "id": "openai-realtime",
    "displayName": "OpenAI 实时语音",
    "group": "realtime",
    "kind": "realtime",
    "protocol": "openai-responses",
    "baseUrl": "https://api.openai.com/v1",
    "apiKeyUrl": "https://platform.openai.com/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "OPENAI_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "gpt-realtime",
        "displayName": "GPT Realtime（稳定别名）",
        "realtimeVoice": "marin"
      },
      {
        "id": "gpt-realtime-2.1",
        "displayName": "GPT Realtime 2.1",
        "realtimeVoice": "marin"
      }
    ]
  },
  {
    "id": "elevenlabs-music",
    "displayName": "ElevenLabs Music",
    "group": "music",
    "kind": "music",
    "musicApi": "elevenlabs-music",
    "protocol": "openai-completions",
    "baseUrl": "https://api.elevenlabs.io/v1",
    "apiKeyUrl": "https://elevenlabs.io/docs/api-reference/music/compose",
    "requiresApiKey": true,
    "defaultEnvVar": "ELEVENLABS_API_KEY",
    "hasLogo": false,
    "models": [
      {
        "id": "music_v2",
        "displayName": "Eleven Music v2"
      }
    ]
  },
  {
    "id": "elevenlabs-sfx",
    "displayName": "ElevenLabs 音效",
    "group": "sfx",
    "kind": "sfx",
    "protocol": "openai-completions",
    "baseUrl": "https://api.elevenlabs.io/v1",
    "apiKeyUrl": "https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert",
    "requiresApiKey": true,
    "defaultEnvVar": "ELEVENLABS_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "eleven_text_to_sound_v2",
        "displayName": "Eleven Sound Effects v2"
      },
      {
        "id": "eleven_text_to_sound_v3",
        "displayName": "Eleven Sound Effects v3"
      }
    ]
  },
  {
    "id": "sunoapi-music",
    "displayName": "SUNO (SunoAPI.org)",
    "group": "music",
    "kind": "music",
    "musicApi": "sunoapi-music",
    "protocol": "openai-completions",
    "baseUrl": "https://api.sunoapi.org/api/v1",
    "apiKeyUrl": "https://docs.sunoapi.org/suno-api/generate-music",
    "requiresApiKey": true,
    "defaultEnvVar": "SUNOAPI_API_KEY",
    "hasLogo": false,
    "models": [
      {
        "id": "V6",
        "displayName": "SUNO V6"
      },
      {
        "id": "V6_WILD",
        "displayName": "SUNO V6 Wild"
      },
      {
        "id": "V6_MINI",
        "displayName": "SUNO V6 Mini"
      }
    ]
  },
  {
    "id": "mureka-music",
    "displayName": "Mureka",
    "group": "music",
    "kind": "music",
    "musicApi": "mureka-music",
    "protocol": "openai-completions",
    "baseUrl": "https://api.mureka.ai/v1",
    "apiKeyUrl": "https://platform.mureka.ai/docs/",
    "requiresApiKey": true,
    "defaultEnvVar": "MUREKA_API_KEY",
    "hasLogo": false,
    "models": [
      {
        "id": "auto",
        "displayName": "Mureka Auto"
      }
    ]
  },
  {
    "id": "doubao-tts",
    "displayName": "豆包语音合成 TTS 2.0",
    "group": "tts",
    "kind": "tts",
    "protocol": "openai-completions",
    "baseUrl": "https://openspeech.bytedance.com/api/v3/tts/unidirectional/sse",
    "apiKeyUrl": "https://console.volcengine.com/speech/new/setting/apikeys",
    "requiresApiKey": true,
    "defaultEnvVar": "VOLCENGINE_SPEECH_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "seed-tts-2.0",
        "displayName": "豆包 TTS 2.0",
        "ttsVoice": "zh_female_vv_uranus_bigtts"
      }
    ]
  },
  {
    "id": "alibaba-tts",
    "displayName": "阿里云 Qwen-Audio 3.0 语音合成",
    "group": "tts",
    "kind": "tts",
    "protocol": "openai-completions",
    "baseUrl": "wss://dashscope.aliyuncs.com/api-ws/v1/inference",
    "apiKeyUrl": "https://bailian.console.aliyun.com/?apiKey=1",
    "requiresApiKey": true,
    "defaultEnvVar": "DASHSCOPE_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "qwen-audio-3.0-tts-plus",
        "displayName": "Qwen-Audio 3.0 TTS Plus",
        "ttsVoice": "longanlingxin"
      },
      {
        "id": "qwen-audio-3.0-tts-flash",
        "displayName": "Qwen-Audio 3.0 TTS Flash",
        "ttsVoice": "longanfengyue"
      }
    ]
  },
  {
    "id": "fish-audio-tts",
    "displayName": "Fish Audio",
    "group": "tts",
    "kind": "tts",
    "protocol": "openai-completions",
    "baseUrl": "https://api.fish.audio/v1",
    "apiKeyUrl": "https://fish.audio/app/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "FISH_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "s2.1-pro",
        "displayName": "Fish Audio S2.1 Pro"
      },
      {
        "id": "drama-3",
        "displayName": "Fish Audio Drama 3"
      },
      {
        "id": "s2-pro",
        "displayName": "Fish Audio S2 Pro"
      },
      {
        "id": "s1",
        "displayName": "Fish Audio S1"
      }
    ]
  },
  {
    "id": "local-tts",
    "displayName": "本机语音合成",
    "group": "tts",
    "kind": "tts",
    "protocol": "openai-completions",
    "baseUrl": "http://127.0.0.1:8880/v1",
    "apiKeyUrl": "https://github.com/remsky/Kokoro-FastAPI",
    "requiresApiKey": false,
    "hasLogo": false,
    "models": [
      {
        "id": "kokoro",
        "displayName": "Kokoro",
        "ttsVoice": "zf_xiaobei"
      }
    ]
  },
  {
    "id": "doubao-stt",
    "displayName": "豆包语音识别 STT 2.0",
    "group": "stt",
    "kind": "stt",
    "protocol": "openai-completions",
    "baseUrl": "https://openspeech.bytedance.com/api/v3/sauc/bigmodel",
    "apiKeyUrl": "https://console.volcengine.com/speech/new/setting/apikeys",
    "requiresApiKey": true,
    "defaultEnvVar": "VOLCENGINE_SPEECH_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "volc.seedasr.sauc.duration",
        "displayName": "豆包 STT 2.0（小时版）"
      },
      {
        "id": "volc.seedasr.sauc.concurrent",
        "displayName": "豆包 STT 2.0（并发版）"
      }
    ]
  },
  {
    "id": "alibaba-asr",
    "displayName": "阿里云 Qwen-Audio 语音识别",
    "group": "stt",
    "kind": "stt",
    "protocol": "openai-completions",
    "baseUrl": "wss://dashscope.aliyuncs.com/api-ws/v1/inference",
    "apiKeyUrl": "https://bailian.console.aliyun.com/?apiKey=1",
    "requiresApiKey": true,
    "defaultEnvVar": "DASHSCOPE_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "qwen-audio-3.1-asr-flash-streaming",
        "displayName": "Qwen-Audio 3.1 ASR Flash Streaming"
      },
      {
        "id": "qwen-audio-3.0-asr-flash-streaming",
        "displayName": "Qwen-Audio 3.0 ASR Flash Streaming"
      },
      {
        "id": "fun-asr-realtime",
        "displayName": "Fun-ASR Realtime"
      }
    ]
  },
  {
    "id": "siliconflow-stt",
    "displayName": "硅基流动 SenseVoice",
    "group": "stt",
    "kind": "stt",
    "protocol": "openai-completions",
    "baseUrl": "https://api.siliconflow.cn/v1",
    "apiKeyUrl": "https://cloud.siliconflow.cn/account/ak",
    "requiresApiKey": true,
    "defaultEnvVar": "SILICONFLOW_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "FunAudioLLM/SenseVoiceSmall",
        "displayName": "SenseVoice Small"
      }
    ]
  },
  {
    "id": "local-stt",
    "displayName": "自建语音识别",
    "group": "stt",
    "kind": "stt",
    "protocol": "openai-completions",
    "baseUrl": "http://127.0.0.1:7860",
    "apiKeyUrl": "https://github.com/FunAudioLLM/SenseVoice",
    "requiresApiKey": false,
    "hasLogo": false,
    "models": [
      {
        "id": "SenseVoiceSmall",
        "displayName": "SenseVoice Small"
      }
    ]
  },
  {
    "id": "doubao-realtime",
    "displayName": "豆包实时语音",
    "group": "realtime",
    "kind": "realtime",
    "protocol": "openai-completions",
    "baseUrl": "https://openspeech.bytedance.com",
    "apiKeyUrl": "https://console.volcengine.com/speech/app",
    "requiresApiKey": true,
    "defaultEnvVar": "VOLCENGINE_SPEECH_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "1.2.6.1",
        "displayName": "豆包 Seeduplex 3.0（全双工）",
        "realtimeVoice": "zh_female_vv_jupiter_bigtts"
      }
    ]
  },
  {
    "id": "litellm",
    "displayName": "LiteLLM（自建网关）",
    "group": "gateway",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "http://localhost:4000/v1",
    "apiKeyUrl": "https://docs.litellm.ai/docs/proxy/virtual_keys",
    "requiresApiKey": true,
    "defaultEnvVar": "LITELLM_API_KEY",
    "hasLogo": true,
    "models": []
  },
  {
    "id": "one-api",
    "displayName": "One API / New API（自建网关）",
    "group": "gateway",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "http://localhost:3000/v1",
    "apiKeyUrl": "https://github.com/songquanpeng/one-api#%E4%BD%BF%E7%94%A8%E6%96%B9%E6%B3%95",
    "requiresApiKey": true,
    "defaultEnvVar": "ONE_API_KEY",
    "hasLogo": true,
    "models": []
  },
  {
    "id": "openrouter",
    "displayName": "OpenRouter",
    "group": "gateway",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://openrouter.ai/api/v1",
    "apiKeyUrl": "https://openrouter.ai/keys",
    "requiresApiKey": true,
    "defaultEnvVar": "OPENROUTER_API_KEY",
    "hasLogo": true,
    "supportsOAuth": true,
    "models": [
      {
        "id": "radixark/daisyrose-27b",
        "displayName": "DaisyRose 27B",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 235929,
        "cost": {
          "input": 0.15,
          "output": 1.875
        }
      },
      {
        "id": "thinkingmachines/inkling-2-mini",
        "displayName": "Inkling 2 Mini",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.075,
          "output": 0.3
        }
      },
      {
        "id": "google/gemini-4-neon",
        "displayName": "Gemini 4 Neon",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 943718,
        "cost": {
          "input": 3,
          "output": 15
        }
      },
      {
        "id": "openai/gpt-6.2-sol",
        "displayName": "GPT-6.2 Sol",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "openai/gpt-6.2-astra",
        "displayName": "GPT-6.2 Astra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "openai/gpt-6.2-sol-pro",
        "displayName": "GPT-6.2 Sol Pro",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "openai/gpt-6.2-astra-pro",
        "displayName": "GPT-6.2 Astra Pro",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "qwen/qwen4-max",
        "displayName": "Qwen4 Max",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 1.425,
          "output": 4.275
        }
      },
      {
        "id": "tencent/hy4-flash",
        "displayName": "Hy4 flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.035,
          "output": 0.1405
        }
      },
      {
        "id": "inclusionai/ling-3.2-flash:free",
        "displayName": "Ling 3.2 Flash (free)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 262144
      },
      {
        "id": "google/gemini-4-hydrogen",
        "displayName": "Gemini 4 Hydrogen",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 943718,
        "cost": {
          "input": 1.5,
          "output": 7.5
        }
      },
      {
        "id": "google/gemini-4-carbon",
        "displayName": "Gemini 4 Carbon",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 943718,
        "cost": {
          "input": 2,
          "output": 10
        }
      }
    ]
  },
  {
    "id": "vercel",
    "displayName": "Vercel AI Gateway",
    "group": "gateway",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://ai-gateway.vercel.sh/v1",
    "apiKeyUrl": "https://vercel.com/d?to=%2F%5Bteam%5D%2F~%2Fai%2Fapi-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "AI_GATEWAY_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "google/gemini-4-neon",
        "displayName": "Gemini 4 Neon",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 1000000,
        "cost": {
          "input": 3,
          "output": 15
        }
      },
      {
        "id": "openai/gpt-6.2-sol",
        "displayName": "GPT-6.2 Sol",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "openai/gpt-6.2-astra",
        "displayName": "GPT-6.2 Astra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "openai/gpt-6.2-astra-fast",
        "displayName": "GPT-6.2 Astra (Fast)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 16,
          "output": 80
        }
      },
      {
        "id": "openai/gpt-6.2-sol-fast",
        "displayName": "GPT-6.2 Sol (Fast)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 4,
          "output": 20
        }
      },
      {
        "id": "alibaba/qwen4-max",
        "displayName": "Qwen 4 Max",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 1.5,
          "output": 4.5
        }
      },
      {
        "id": "tencent/hy4-flash",
        "displayName": "Tencent Hy4 Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1024000,
        "maxOutputTokens": 64000,
        "cost": {
          "input": 0.035,
          "output": 0.1405
        }
      },
      {
        "id": "recursive/flint-v1.0",
        "displayName": "Flint",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 262144
      },
      {
        "id": "google/gemini-4-hydrogen",
        "displayName": "Gemini 4 Hydrogen",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 1000000,
        "cost": {
          "input": 1.5,
          "output": 7.5
        }
      },
      {
        "id": "paperinstruments/ultramarine-1-flash",
        "displayName": "Ultramarine 1 Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131000,
        "cost": {
          "input": 0.15,
          "output": 0.5
        }
      },
      {
        "id": "google/gemini-4-carbon",
        "displayName": "Gemini 4 Carbon",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 1000000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "anthropic/claude-fable-5.2",
        "displayName": "Claude Fable 5.2",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      }
    ]
  },
  {
    "id": "opencode-zen",
    "displayName": "OpenCode Zen",
    "group": "gateway",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://opencode.ai/zen/v1",
    "apiKeyUrl": "https://opencode.ai/auth",
    "requiresApiKey": true,
    "defaultEnvVar": "OPENCODE_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "glm-5.3-fast",
        "displayName": "GLM-5.3 Fast",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 2.8,
          "output": 8.8
        }
      },
      {
        "id": "kimi-k3.1-pro-fast",
        "displayName": "Kimi K3.1 Pro Fast",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 4,
          "output": 20
        }
      },
      {
        "id": "deepseek-v4.1-flash-fast",
        "displayName": "DeepSeek V4.1 Flash 1214 Fast",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.6,
          "output": 2.4
        }
      },
      {
        "id": "deepseek-v4.1-flash-free",
        "displayName": "DeepSeek V4.1 Flash 1214 Free",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 200000,
        "maxOutputTokens": 32000
      },
      {
        "id": "deepseek-v4.1-flash",
        "displayName": "DeepSeek V4.1 Flash 1214",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.12,
          "output": 0.48
        }
      },
      {
        "id": "deepseek-v4.1-flash-ultra-fast",
        "displayName": "DeepSeek V4.1 Flash 1214 Ultra Fast",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 1.2,
          "output": 4.8
        }
      },
      {
        "id": "flint-v1.1-free",
        "displayName": "Flint 1.1 Free",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 262144
      },
      {
        "id": "amazon-ergo-1.0",
        "displayName": "Amazon Ergo 1.0",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 1.1,
          "output": 3.3
        }
      },
      {
        "id": "hy4-flash-free",
        "displayName": "Hy4.1 flash Free",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536
      },
      {
        "id": "iceman-free",
        "displayName": "Iceman Free",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 131072
      },
      {
        "id": "hy4",
        "displayName": "Hy4",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.834,
          "output": 2.501
        }
      },
      {
        "id": "kimi-k3.1-pro",
        "displayName": "Kimi K3.1 Pro",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 2,
          "output": 10
        }
      }
    ]
  },
  {
    "id": "cloudflare-ai-gateway",
    "displayName": "Cloudflare AI Gateway",
    "group": "gateway",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "",
    "apiKeyUrl": "https://dash.cloudflare.com/profile/api-tokens",
    "requiresApiKey": true,
    "defaultEnvVar": "CLOUDFLARE_API_TOKEN",
    "hasLogo": true,
    "models": [
      {
        "id": "openai/gpt-6.2-sol",
        "displayName": "GPT-6.2 Sol",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "openai/gpt-6.2-astra",
        "displayName": "GPT-6.2 Astra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "google/gemini-4-hydrogen",
        "displayName": "Gemini 4 Hydrogen",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 1.5,
          "output": 7.5
        }
      },
      {
        "id": "google/gemini-4-carbon",
        "displayName": "Gemini 4 Carbon",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "anthropic/claude-fable-5.2",
        "displayName": "Claude Fable 5.2",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "meta/muse-ember-1.0",
        "displayName": "Muse Ember",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 524288,
        "cost": {
          "input": 0.1,
          "output": 0.5
        }
      },
      {
        "id": "openai/gpt-6.1-terra",
        "displayName": "GPT-6.1 Terra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 1,
          "output": 5
        }
      },
      {
        "id": "moonshotai/kimi-k3.1-pro",
        "displayName": "Kimi K3.1 Pro",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "minimax/m3.1-flash",
        "displayName": "MiniMax-M3.1-Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 512000,
        "cost": {
          "input": 0.15,
          "output": 0.6
        }
      },
      {
        "id": "deepseek-ai/deepseek-v4.1-flash-1017",
        "displayName": "DeepSeek V4.1 Flash 1017",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "meta/muse-spark-open",
        "displayName": "Muse Spark Open",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1040000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 1.25,
          "output": 4.25
        }
      },
      {
        "id": "google/gemini-4-argon",
        "displayName": "Gemini 4 Argon",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 2,
          "output": 10
        }
      }
    ]
  },
  {
    "id": "openai",
    "displayName": "OpenAI",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-responses",
    "baseUrl": "https://api.openai.com/v1",
    "apiKeyUrl": "https://platform.openai.com/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "OPENAI_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "gpt-6.2-sol",
        "displayName": "GPT-6.2 Sol",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "off": null,
          "minimal": null,
          "xhigh": "xhigh",
          "max": "max"
        },
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "gpt-6.2-astra",
        "displayName": "GPT-6.2 Astra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "off": null,
          "minimal": null,
          "xhigh": "xhigh",
          "max": "max"
        },
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "gpt-6.1-terra",
        "displayName": "GPT-6.1 Terra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 1,
          "output": 5
        }
      },
      {
        "id": "gpt-6.1-sol",
        "displayName": "GPT-6.1 Sol",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "off": null,
          "minimal": null,
          "xhigh": "xhigh",
          "max": "max"
        },
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "gpt-6-luna",
        "displayName": "GPT-6 Luna",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "minimal": null,
          "xhigh": "xhigh",
          "max": "max"
        },
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 0.1,
          "output": 0.5
        }
      },
      {
        "id": "gpt-6-sol",
        "displayName": "GPT-6 Sol",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "minimal": null,
          "xhigh": "xhigh",
          "max": "max"
        },
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "gpt-6-astra",
        "displayName": "GPT-6 Astra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "minimal": null,
          "xhigh": "xhigh",
          "max": "max"
        },
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 10,
          "output": 50
        }
      },
      {
        "id": "gpt-daybreak-red-latest",
        "displayName": "Daybreak Red",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 400000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 12.5,
          "output": 75
        }
      },
      {
        "id": "gpt-daybreak-blue-latest",
        "displayName": "Daybreak Blue",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 4,
          "output": 20
        }
      },
      {
        "id": "gpt-5.6-terra",
        "displayName": "GPT-5.6 Terra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 12
        }
      },
      {
        "id": "gpt-5.6-luna",
        "displayName": "GPT-5.6 Luna",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 0.2,
          "output": 1.2
        }
      },
      {
        "id": "gpt-5.6",
        "displayName": "GPT-5.6",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "minimal": null,
          "low": "low",
          "medium": "medium",
          "high": "high",
          "xhigh": "xhigh",
          "max": "max"
        },
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 4,
          "output": 20
        }
      }
    ]
  },
  {
    "id": "anthropic",
    "displayName": "Anthropic",
    "group": "cloud",
    "kind": "chat",
    "protocol": "anthropic-messages",
    "baseUrl": "https://api.anthropic.com",
    "apiKeyUrl": "https://console.anthropic.com/settings/keys",
    "requiresApiKey": true,
    "defaultEnvVar": "ANTHROPIC_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "claude-fable-5-2",
        "displayName": "Claude Fable 5.2",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "xhigh": "xhigh",
          "max": "max"
        },
        "adaptiveThinking": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "claude-haiku-5-5",
        "displayName": "Claude Haiku 5.5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 0.1,
          "output": 0.5
        }
      },
      {
        "id": "claude-sonnet-5-5",
        "displayName": "Claude Sonnet 5.5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "off": null,
          "xhigh": "xhigh",
          "max": "max"
        },
        "adaptiveThinking": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "claude-opus-5-5",
        "displayName": "Claude Opus 5.5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "off": null,
          "xhigh": "xhigh",
          "max": "max"
        },
        "adaptiveThinking": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 4,
          "output": 20
        }
      },
      {
        "id": "claude-fable-5-1",
        "displayName": "Claude Fable 5.1",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "xhigh": "xhigh",
          "max": "max"
        },
        "adaptiveThinking": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 10,
          "output": 50
        }
      },
      {
        "id": "claude-opus-5",
        "displayName": "Claude Opus 5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 5,
          "output": 25
        }
      },
      {
        "id": "claude-sonnet-5",
        "displayName": "Claude Sonnet 5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "claude-fable-5",
        "displayName": "Claude Fable 5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 10,
          "output": 50
        }
      },
      {
        "id": "claude-opus-4-8",
        "displayName": "Claude Opus 4.8",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 5,
          "output": 25
        }
      },
      {
        "id": "claude-opus-4-7",
        "displayName": "Claude Opus 4.7",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 5,
          "output": 25
        }
      },
      {
        "id": "claude-sonnet-4-6",
        "displayName": "Claude Sonnet 4.6",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 3,
          "output": 15
        }
      },
      {
        "id": "claude-opus-4-6",
        "displayName": "Claude Opus 4.6",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 5,
          "output": 25
        }
      }
    ]
  },
  {
    "id": "google",
    "displayName": "Google",
    "group": "cloud",
    "kind": "chat",
    "protocol": "google-generative-ai",
    "baseUrl": "https://generativelanguage.googleapis.com/v1beta",
    "apiKeyUrl": "https://aistudio.google.com/apikey",
    "requiresApiKey": true,
    "defaultEnvVar": "GOOGLE_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "gemini-4-neon",
        "displayName": "Gemini 4 Neon",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 3,
          "output": 15
        }
      },
      {
        "id": "gemini-4-hydrogen",
        "displayName": "Gemini 4 Hydrogen",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 1.5,
          "output": 7.5
        }
      },
      {
        "id": "gemini-4-carbon",
        "displayName": "Gemini 4 Carbon",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 32768,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "gemini-4-argon",
        "displayName": "Gemini 4 Argon",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 32768,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "gemini-flash-latest",
        "displayName": "Gemini Flash Latest",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.75,
          "output": 3.75
        }
      },
      {
        "id": "gemini-3.8-flash",
        "displayName": "Gemini 3.8 Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.75,
          "output": 3.75
        }
      },
      {
        "id": "gemini-flash-lite-latest",
        "displayName": "Gemini Flash-Lite Latest",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.3,
          "output": 2.5
        }
      },
      {
        "id": "gemini-3.6-flash",
        "displayName": "Gemini 3.6 Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.75,
          "output": 3.75
        }
      },
      {
        "id": "gemini-3.5-flash-lite",
        "displayName": "Gemini 3.5 Flash Lite",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.3,
          "output": 2.5
        }
      },
      {
        "id": "gemma-4-31b-it",
        "displayName": "Gemma 4 31B IT",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 32768
      },
      {
        "id": "gemma-4-26b-a4b-it",
        "displayName": "Gemma 4 26B A4B IT",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 32768
      },
      {
        "id": "gemini-pro-latest",
        "displayName": "Gemini Pro Latest",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 2,
          "output": 12
        }
      }
    ]
  },
  {
    "id": "xai",
    "displayName": "xAI",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.x.ai/v1",
    "apiKeyUrl": "https://console.x.ai/team/default/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "XAI_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "grok-4.7",
        "displayName": "Grok 4.7",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 500000,
        "maxOutputTokens": 500000,
        "cost": {
          "input": 2,
          "output": 6
        }
      },
      {
        "id": "grok-4.6",
        "displayName": "Grok 4.6",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "minimal": null,
          "xhigh": "xhigh",
          "max": null
        },
        "contextWindow": 500000,
        "cost": {
          "input": 2,
          "output": 6
        }
      },
      {
        "id": "grok-4.5",
        "displayName": "Grok 4.5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 500000,
        "maxOutputTokens": 500000,
        "cost": {
          "input": 2,
          "output": 6
        }
      },
      {
        "id": "grok-4.3",
        "displayName": "Grok 4.3",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 30000,
        "cost": {
          "input": 1.25,
          "output": 2.5
        }
      },
      {
        "id": "grok-4.20-0309-non-reasoning",
        "displayName": "Grok 4.20 (Non-Reasoning)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": false,
        "contextWindow": 1000000,
        "maxOutputTokens": 30000,
        "cost": {
          "input": 1.25,
          "output": 2.5
        }
      },
      {
        "id": "grok-4.20-0309-reasoning",
        "displayName": "Grok 4.20 (Reasoning)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 30000,
        "cost": {
          "input": 1.25,
          "output": 2.5
        }
      },
      {
        "id": "grok-4.20-multi-agent-0309",
        "displayName": "Grok 4.20 Multi-Agent",
        "supportsVision": true,
        "supportsTools": false,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 30000,
        "cost": {
          "input": 1.25,
          "output": 2.5
        }
      }
    ]
  },
  {
    "id": "mistral",
    "displayName": "Mistral",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.mistral.ai/v1",
    "apiKeyUrl": "https://console.mistral.ai/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "MISTRAL_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "deepseek-v4-1-flash-1017",
        "displayName": "DeepSeek V4.1 Flash 1017",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "mistral-large-4",
        "displayName": "Mistral Large 4",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 0.7,
          "output": 2.1
        }
      },
      {
        "id": "mistral-large-latest",
        "displayName": "Mistral Large (latest)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 0.7,
          "output": 2.1
        }
      },
      {
        "id": "zai-glm-5-3-flash",
        "displayName": "GLM-5.3-Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.15,
          "output": 0.5
        }
      },
      {
        "id": "zai-glm-5-3",
        "displayName": "GLM-5.3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 1.4,
          "output": 4.4
        }
      },
      {
        "id": "mistral-small-latest",
        "displayName": "Mistral Small (latest)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 256000,
        "cost": {
          "input": 0.15,
          "output": 0.6
        }
      },
      {
        "id": "mistral-small-2603",
        "displayName": "Mistral Small 4",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 256000,
        "cost": {
          "input": 0.15,
          "output": 0.6
        }
      }
    ]
  },
  {
    "id": "groq",
    "displayName": "Groq",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.groq.com/openai/v1",
    "apiKeyUrl": "https://console.groq.com/keys",
    "requiresApiKey": true,
    "defaultEnvVar": "GROQ_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "qwen/qwen3.8-27b",
        "displayName": "Qwen3.8 27B",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 131072,
        "maxOutputTokens": 16384,
        "cost": {
          "input": 0.8,
          "output": 4
        }
      }
    ]
  },
  {
    "id": "cerebras",
    "displayName": "Cerebras",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.cerebras.ai/v1",
    "apiKeyUrl": "https://cloud.cerebras.ai/platform/apikeys",
    "requiresApiKey": true,
    "defaultEnvVar": "CEREBRAS_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "qwen-3.8-27b",
        "displayName": "Qwen3.8 27B",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 131072,
        "maxOutputTokens": 40960,
        "cost": {
          "input": 0.99,
          "output": 1.49
        }
      }
    ]
  },
  {
    "id": "togetherai",
    "displayName": "Together AI",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.together.xyz/v1",
    "apiKeyUrl": "https://api.together.xyz/settings/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "TOGETHER_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "Qwen/Qwen4-Max",
        "displayName": "Qwen4 Max",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 1.05,
          "output": 3.15
        }
      },
      {
        "id": "thinkingmachines/Inkling-2-Small",
        "displayName": "Inkling 2 Small",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.3,
          "output": 1
        }
      },
      {
        "id": "tencent/Hy4",
        "displayName": "Hy4",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.834,
          "output": 2.501
        }
      },
      {
        "id": "moonshotai/Kimi-K3.1-Pro",
        "displayName": "Kimi K3.1 Pro",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "MiniMaxAI/MiniMax-M3.1-Flash",
        "displayName": "MiniMax-M3.1-Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 512000,
        "cost": {
          "input": 0.15,
          "output": 0.6
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash-1017",
        "displayName": "DeepSeek V4.1 Flash 1017",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "meta-models/Muse-Spark-Open-816B-A42B",
        "displayName": "Muse Spark Open",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 1.25,
          "output": 4.25
        }
      },
      {
        "id": "nvidia/NVIDIA-Nemotron-3.5-Super-VL",
        "displayName": "Nemotron 3.5 Super VL 120B A12B",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 0.15,
          "output": 0.5
        }
      },
      {
        "id": "reflection/Beam-1.0-501B-A23B",
        "displayName": "Beam 1.0 501B A23B",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.4,
          "output": 1.2
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash",
        "displayName": "DeepSeek V4.1 Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "zai-org/GLM-5.3-Flash",
        "displayName": "GLM-5.3-Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048575,
        "maxOutputTokens": 400000,
        "cost": {
          "input": 0.15,
          "output": 0.5
        }
      },
      {
        "id": "zai-org/GLM-5.3",
        "displayName": "GLM-5.3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048575,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 1.4,
          "output": 4.4
        }
      }
    ]
  },
  {
    "id": "fireworks-ai",
    "displayName": "Fireworks AI",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.fireworks.ai/inference/v1",
    "apiKeyUrl": "https://app.fireworks.ai/settings/users/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "FIREWORKS_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "accounts/fireworks/models/kimi-k3p1-pro",
        "displayName": "Kimi K3.1 Pro",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "accounts/fireworks/models/minimax-m3p1-flash",
        "displayName": "MiniMax-M3.1-Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 512000,
        "cost": {
          "input": 0.15,
          "output": 0.6
        }
      },
      {
        "id": "accounts/fireworks/routers/deepseek-v4p1-flash-1017-spot",
        "displayName": "DeepSeek V4.1 Flash 1017 Spot",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.15,
          "output": 0.6
        }
      },
      {
        "id": "accounts/fireworks/routers/deepseek-flash-latest",
        "displayName": "DeepSeek Flash Latest",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast",
        "displayName": "DeepSeek V4.1 Flash 1017 Ultra-fast",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 1.2,
          "output": 4.8
        }
      },
      {
        "id": "accounts/fireworks/models/deepseek-v4p1-flash-1017",
        "displayName": "DeepSeek V4.1 Flash 1017",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "accounts/fireworks/models/muse-spark-open",
        "displayName": "Muse Spark Open",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 1.25,
          "output": 4.25
        }
      },
      {
        "id": "accounts/fireworks/models/ember-1",
        "displayName": "Ember-1",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 3,
          "output": 15
        }
      },
      {
        "id": "accounts/fireworks/routers/deepseek-v4p1-flash-spot",
        "displayName": "DeepSeek V4.1 Flash Spot",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.15,
          "output": 0.6
        }
      },
      {
        "id": "accounts/fireworks/models/deepseek-v4p1-flash",
        "displayName": "DeepSeek V4.1 Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "accounts/fireworks/routers/glm-flash-latest",
        "displayName": "GLM Flash Latest (GLM 5.3 Flash)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048573,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.15,
          "output": 0.5
        }
      },
      {
        "id": "accounts/fireworks/models/glm-5p3-flash",
        "displayName": "GLM 5.3 Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048573,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.15,
          "output": 0.5
        }
      }
    ]
  },
  {
    "id": "deepinfra",
    "displayName": "Deep Infra",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.deepinfra.com/v1/openai",
    "apiKeyUrl": "https://deepinfra.com/dash/api_keys",
    "requiresApiKey": true,
    "defaultEnvVar": "DEEPINFRA_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "Qwen/Qwen4-Max",
        "displayName": "Qwen4 Max",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 1.413,
          "output": 4.24
        }
      },
      {
        "id": "tencent/Hy4-flash",
        "displayName": "Hy4 flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.07,
          "output": 0.281
        }
      },
      {
        "id": "thinkingmachines/Inkling-2-Small",
        "displayName": "Inkling 2 Small",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.3,
          "output": 1
        }
      },
      {
        "id": "tencent/Hy4",
        "displayName": "Hy4",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.834,
          "output": 2.501
        }
      },
      {
        "id": "moonshotai/Kimi-K3.1-Pro",
        "displayName": "Kimi K3.1 Pro",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 943718,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash-1017",
        "displayName": "DeepSeek V4.1 Flash 1017",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.2,
          "output": 0.6
        }
      },
      {
        "id": "XiaomiMiMo/MiMo-V2.6-Flash",
        "displayName": "MiMo-V2.6-Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.14,
          "output": 0.28
        }
      },
      {
        "id": "XiaomiMiMo/MiMo-V2.6-Pro",
        "displayName": "MiMo-V2.6-Pro",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.43,
          "output": 0.87
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash",
        "displayName": "DeepSeek V4.1 Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.2,
          "output": 0.6
        }
      },
      {
        "id": "tencent/Hy4-preview",
        "displayName": "Hy4 preview",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 64000,
        "cost": {
          "input": 0.834,
          "output": 2.501
        }
      },
      {
        "id": "zai-org/GLM-5.3-Flash",
        "displayName": "GLM-5.3-Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.15,
          "output": 0.5
        }
      },
      {
        "id": "Qwen/Qwen3.8-Flash",
        "displayName": "Qwen3.8 Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": false,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.113,
          "output": 0.382
        }
      }
    ]
  },
  {
    "id": "perplexity",
    "displayName": "Perplexity",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.perplexity.ai",
    "apiKeyUrl": "https://www.perplexity.ai/account/api/keys",
    "requiresApiKey": true,
    "defaultEnvVar": "PERPLEXITY_API_KEY",
    "hasLogo": true,
    "models": []
  },
  {
    "id": "cohere",
    "displayName": "Cohere",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.cohere.ai/compatibility/v1",
    "apiKeyUrl": "https://dashboard.cohere.com/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "COHERE_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "north-mini-code-1-0",
        "displayName": "North Mini Code",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 256000,
        "maxOutputTokens": 64000
      },
      {
        "id": "command-a-plus-05-2026",
        "displayName": "Command A Plus",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 128000,
        "maxOutputTokens": 64000,
        "cost": {
          "input": 2.5,
          "output": 10
        }
      },
      {
        "id": "north-small-translate-09-2026",
        "displayName": "North Small Translate",
        "supportsVision": false,
        "supportsTools": false,
        "supportsReasoning": false,
        "contextWindow": 32768,
        "maxOutputTokens": 16000
      }
    ]
  },
  {
    "id": "huggingface",
    "displayName": "Hugging Face",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://router.huggingface.co/v1",
    "apiKeyUrl": "https://huggingface.co/settings/tokens",
    "requiresApiKey": true,
    "defaultEnvVar": "HF_TOKEN",
    "hasLogo": true,
    "models": [
      {
        "id": "thinkingmachines/Inkling-2-Mini",
        "displayName": "Inkling 2 Mini",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.12,
          "output": 0.5
        }
      },
      {
        "id": "tencent/Hy4-flash",
        "displayName": "Hy4 flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.035,
          "output": 0.1405
        }
      },
      {
        "id": "thinkingmachines/Inkling-2-Small",
        "displayName": "Inkling 2 Small",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.3,
          "output": 1
        }
      },
      {
        "id": "tencent/Hy4",
        "displayName": "Hy4",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.417,
          "output": 1.2505
        }
      },
      {
        "id": "moonshotai/Kimi-K3.1-Pro",
        "displayName": "Kimi K3.1 Pro",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "MiniMaxAI/MiniMax-M3.1-Flash",
        "displayName": "MiniMax-M3.1-Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 512000,
        "cost": {
          "input": 0.15,
          "output": 0.6
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash-1017",
        "displayName": "DeepSeek V4.1 Flash 1017",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash",
        "displayName": "DeepSeek V4.1 Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "tencent/Hy4-preview",
        "displayName": "Hy4 preview",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 64000,
        "cost": {
          "input": 0.834,
          "output": 2.501
        }
      },
      {
        "id": "zai-org/GLM-5.3-Flash",
        "displayName": "GLM-5.3-Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.15,
          "output": 0.5
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4-Flash-Vision-Exp",
        "displayName": "DeepSeek V4 Flash Vision Exp",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.44,
          "output": 1.32
        }
      },
      {
        "id": "zai-org/GLM-5.3",
        "displayName": "GLM-5.3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 1.4,
          "output": 4.4
        }
      }
    ]
  },
  {
    "id": "nebius",
    "displayName": "Nebius Token Factory",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.studio.nebius.ai/v1",
    "apiKeyUrl": "https://console.nebius.com/settings/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "NEBIUS_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "thinkingmachines/Inkling-2-Small",
        "displayName": "Inkling 2 Small",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 0.3,
          "output": 1
        }
      },
      {
        "id": "moonshotai/Kimi-K3.1-Pro",
        "displayName": "Kimi K3.1 Pro",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "MiniMaxAI/MiniMax-M3.1-Flash",
        "displayName": "MiniMax-M3.1-Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 0.15,
          "output": 0.6
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash-1017",
        "displayName": "DeepSeek V4.1 Flash 1017",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash-1017-fast",
        "displayName": "DeepSeek V4.1 Flash 1017 (fast)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 0.6,
          "output": 2.4
        }
      },
      {
        "id": "meta-models/muse-spark-open",
        "displayName": "Muse Spark Open",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 1.25,
          "output": 4.25
        }
      },
      {
        "id": "nvidia/Nemotron-3.5-Super-VL",
        "displayName": "Nemotron 3.5 Super VL 120B A12B",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 0.3,
          "output": 0.9
        }
      },
      {
        "id": "reflection/beam",
        "displayName": "Beam 1.0 501B A23B",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.25,
          "output": 1
        }
      },
      {
        "id": "zai-org/GLM-5.3-Flash",
        "displayName": "GLM-5.3-Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1024000,
        "maxOutputTokens": 1024000,
        "cost": {
          "input": 0.15,
          "output": 0.5
        }
      },
      {
        "id": "zai-org/GLM-5.3",
        "displayName": "GLM-5.3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1024000,
        "maxOutputTokens": 1024000,
        "cost": {
          "input": 1.4,
          "output": 4.4
        }
      },
      {
        "id": "Qwen/Qwen3.8-27B",
        "displayName": "Qwen3.8 27B",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 0.45,
          "output": 3
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4-Pro-0813",
        "displayName": "DeepSeek V4 Pro 0813",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 979000,
        "maxOutputTokens": 979000,
        "cost": {
          "input": 1.32,
          "output": 3.96
        }
      }
    ]
  },
  {
    "id": "baseten",
    "displayName": "Baseten",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://inference.baseten.co/v1",
    "apiKeyUrl": "https://app.baseten.co/settings/api_keys",
    "requiresApiKey": true,
    "defaultEnvVar": "BASETEN_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "moonshotai/Kimi-K3.1-Pro",
        "displayName": "Kimi K3.1 Pro",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash-1017-Fast",
        "displayName": "DeepSeek V4.1 Flash 1017 Fast",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 0.6,
          "output": 2.4
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash-1017",
        "displayName": "DeepSeek V4.1 Flash 1017",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash",
        "displayName": "DeepSeek V4.1 Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 32768,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash-Fast",
        "displayName": "DeepSeek V4.1 Flash Fast",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 32768,
        "cost": {
          "input": 0.6,
          "output": 2.4
        }
      },
      {
        "id": "zai-org/GLM-5.3-Flash",
        "displayName": "GLM 5.3 Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.15,
          "output": 0.5
        }
      },
      {
        "id": "zai-org/GLM-5.3-Fast",
        "displayName": "GLM 5.3 Fast",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 2.1,
          "output": 6.6
        }
      },
      {
        "id": "zai-org/GLM-5.3",
        "displayName": "GLM 5.3",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 1.4,
          "output": 4.4
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4-Pro-0813",
        "displayName": "DeepSeek V4 Pro 0813",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 1.32,
          "output": 3.96
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4-Flash-0731",
        "displayName": "DeepSeek V4 Flash 0731",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.13,
          "output": 0.26
        }
      },
      {
        "id": "moonshotai/Kimi-K3",
        "displayName": "Kimi K3",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 3,
          "output": 15
        }
      },
      {
        "id": "zai-org/GLM-5.2-Fast",
        "displayName": "GLM 5.2 Fast",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 2.1,
          "output": 6.6
        }
      }
    ]
  },
  {
    "id": "venice",
    "displayName": "Venice AI",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.venice.ai/api/v1",
    "apiKeyUrl": "https://venice.ai/settings/api",
    "requiresApiKey": true,
    "defaultEnvVar": "VENICE_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "gemini-4-neon",
        "displayName": "Gemini 4 Neon",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 3.75,
          "output": 18.75
        }
      },
      {
        "id": "openai-gpt-62-sol-pro",
        "displayName": "GPT-6.2 Sol Pro",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "openai-gpt-62-astra",
        "displayName": "GPT-6.2 Astra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "openai-gpt-62-sol",
        "displayName": "GPT-6.2 Sol",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "openai-gpt-62-astra-pro",
        "displayName": "GPT-6.2 Astra Pro",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "qwen-4-max",
        "displayName": "Qwen 4 Max",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 393216,
        "cost": {
          "input": 1.875,
          "output": 5.625
        }
      },
      {
        "id": "glm-5-3-flash-uncensored",
        "displayName": "GLM 5.3 Flash Uncensored",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.165,
          "output": 0.55
        }
      },
      {
        "id": "gemini-4-hydrogen",
        "displayName": "Gemini 4 Hydrogen",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 1.875,
          "output": 9.375
        }
      },
      {
        "id": "gemini-4-carbon",
        "displayName": "Gemini 4 Carbon",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 2.5,
          "output": 12.5
        }
      },
      {
        "id": "claude-fable-5-2",
        "displayName": "Claude Fable 5.2",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "deepseek-v4-1-flash-1017-uncensored",
        "displayName": "DeepSeek V4.1 Flash 1017 Uncensored",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.33,
          "output": 1.32
        }
      },
      {
        "id": "openai-gpt-61-terra",
        "displayName": "GPT-6.1 Terra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 1,
          "output": 5
        }
      }
    ]
  },
  {
    "id": "inference",
    "displayName": "Inference",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.inference.net/v1",
    "apiKeyUrl": "https://inference.net/dashboard/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "INFERENCE_API_KEY",
    "hasLogo": true,
    "models": []
  },
  {
    "id": "meta",
    "displayName": "Meta",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-responses",
    "baseUrl": "https://api.meta.ai/v1",
    "apiKeyUrl": "https://dev.meta.ai/docs",
    "requiresApiKey": true,
    "defaultEnvVar": "META_MODEL_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "muse-wonder-1.0",
        "displayName": "Muse Wonder",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 4,
          "output": 20
        }
      },
      {
        "id": "muse-spark-1.3",
        "displayName": "Muse Spark 1.3",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 1.25,
          "output": 4.25
        }
      }
    ]
  },
  {
    "id": "amazon-bedrock",
    "displayName": "Amazon Bedrock",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "",
    "apiKeyUrl": "https://docs.aws.amazon.com/bedrock/latest/userguide/api-setup.html",
    "requiresApiKey": true,
    "defaultEnvVar": "AWS_ACCESS_KEY_ID",
    "hasLogo": true,
    "models": [
      {
        "id": "us.openai.gpt-6.2-sol",
        "displayName": "GPT-6.2 Sol (US)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2.2,
          "output": 11
        }
      },
      {
        "id": "openai.gpt-6.2-sol",
        "displayName": "GPT-6.2 Sol",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2.2,
          "output": 11
        }
      },
      {
        "id": "openai.gpt-6.2-astra",
        "displayName": "GPT-6.2 Astra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8.8,
          "output": 44
        }
      },
      {
        "id": "global.openai.gpt-6.2-sol",
        "displayName": "GPT-6.2 Sol (Global)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "us.openai.gpt-6.2-astra",
        "displayName": "GPT-6.2 Astra (US)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8.8,
          "output": 44
        }
      },
      {
        "id": "global.openai.gpt-6.2-astra",
        "displayName": "GPT-6.2 Astra (Global)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "global.anthropic.claude-fable-5-2",
        "displayName": "Claude Fable 5.2 (Global)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "anthropic.claude-fable-5-2",
        "displayName": "Claude Fable 5.2",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8.8,
          "output": 44
        }
      },
      {
        "id": "us.anthropic.claude-fable-5-2",
        "displayName": "Claude Fable 5.2 (US)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8.8,
          "output": 44
        }
      },
      {
        "id": "global.openai.gpt-6.1-terra",
        "displayName": "GPT-6.1 Terra (Global)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 1,
          "output": 5
        }
      },
      {
        "id": "us.openai.gpt-6.1-terra",
        "displayName": "GPT-6.1 Terra (US)",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 1.1,
          "output": 5.5
        }
      },
      {
        "id": "openai.gpt-6.1-terra",
        "displayName": "GPT-6.1 Terra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 1.1,
          "output": 5.5
        }
      }
    ]
  },
  {
    "id": "azure",
    "displayName": "Azure",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "",
    "apiKeyUrl": "https://portal.azure.com/#browse/Microsoft.CognitiveServices%2Faccounts",
    "requiresApiKey": true,
    "defaultEnvVar": "AZURE_RESOURCE_NAME",
    "hasLogo": true,
    "models": [
      {
        "id": "gpt-6.2-sol",
        "displayName": "GPT-6.2 Sol",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "gpt-6.2-astra",
        "displayName": "GPT-6.2 Astra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "claude-fable-5-2",
        "displayName": "Claude Fable 5.2",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "gpt-6.1-terra",
        "displayName": "GPT-6.1 Terra",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 1,
          "output": 5
        }
      },
      {
        "id": "claude-haiku-5-5",
        "displayName": "Claude Haiku 5.5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 0.1,
          "output": 0.5
        }
      },
      {
        "id": "gpt-6.1-sol",
        "displayName": "GPT-6.1 Sol",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "claude-sonnet-5-5",
        "displayName": "Claude Sonnet 5.5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "gpt-6-luna",
        "displayName": "GPT-6 Luna",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 0.1,
          "output": 0.5
        }
      },
      {
        "id": "claude-opus-5-5",
        "displayName": "Claude Opus 5.5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 4,
          "output": 20
        }
      },
      {
        "id": "gpt-6-sol",
        "displayName": "GPT-6 Sol",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "grok-4.7",
        "displayName": "Grok 4.7",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 500000,
        "maxOutputTokens": 500000,
        "cost": {
          "input": 2,
          "output": 6
        }
      },
      {
        "id": "deepseek-v4.1-flash",
        "displayName": "DeepSeek-V4.1-Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      }
    ]
  },
  {
    "id": "google-vertex",
    "displayName": "Vertex",
    "group": "cloud",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "",
    "apiKeyUrl": "https://console.cloud.google.com/apis/credentials",
    "requiresApiKey": true,
    "defaultEnvVar": "GOOGLE_VERTEX_PROJECT",
    "hasLogo": true,
    "models": [
      {
        "id": "gemini-4-neon",
        "displayName": "Gemini 4 Neon",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 3,
          "output": 15
        }
      },
      {
        "id": "gemini-4-hydrogen",
        "displayName": "Gemini 4 Hydrogen",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 1.5,
          "output": 7.5
        }
      },
      {
        "id": "gemini-4-carbon",
        "displayName": "Gemini 4 Carbon",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "claude-fable-5-2@default",
        "displayName": "Claude Fable 5.2",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 8,
          "output": 40
        }
      },
      {
        "id": "gemini-4-argon",
        "displayName": "Gemini 4 Argon",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "claude-haiku-5-5@default",
        "displayName": "Claude Haiku 5.5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 0.1,
          "output": 0.5
        }
      },
      {
        "id": "claude-sonnet-5-5@default",
        "displayName": "Claude Sonnet 5.5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 2,
          "output": 10
        }
      },
      {
        "id": "claude-opus-5-5@default",
        "displayName": "Claude Opus 5.5",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 4,
          "output": 20
        }
      },
      {
        "id": "xai/grok-4.7",
        "displayName": "Grok 4.7",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 524288,
        "maxOutputTokens": 500000,
        "cost": {
          "input": 2,
          "output": 6
        }
      },
      {
        "id": "gemini-3.8-flash",
        "displayName": "Gemini 3.8 Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.75,
          "output": 3.75
        }
      },
      {
        "id": "claude-fable-5-1@default",
        "displayName": "Claude Fable 5.1",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 128000,
        "cost": {
          "input": 10,
          "output": 50
        }
      },
      {
        "id": "gemini-3.7-flash",
        "displayName": "Gemini 3.7 Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.75,
          "output": 3.75
        }
      }
    ]
  },
  {
    "id": "alibaba",
    "displayName": "阿里云百炼（通义千问）",
    "group": "cn",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "apiKeyUrl": "https://bailian.console.aliyun.com/?tab=model#/api-key",
    "requiresApiKey": true,
    "defaultEnvVar": "DASHSCOPE_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "qwen3.8-omni-flash",
        "displayName": "Qwen3.8 Omni Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.15,
          "output": 0.47
        }
      },
      {
        "id": "qwen3.8-flash",
        "displayName": "Qwen3.8 Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.15,
          "output": 0.47
        }
      },
      {
        "id": "qwen3.8-max",
        "displayName": "Qwen3.8 Max",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 2,
          "output": 6
        }
      },
      {
        "id": "deepseek-v4-flash-0731",
        "displayName": "DeepSeek V4 Flash 0731",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.44,
          "output": 1.32
        }
      },
      {
        "id": "kimi-k3",
        "displayName": "Kimi K3",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 3,
          "output": 15
        }
      },
      {
        "id": "qwen3.7-flash",
        "displayName": "Qwen3.7 Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.03,
          "output": 0.13
        }
      },
      {
        "id": "glm-5.2",
        "displayName": "GLM-5.2",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 1.4,
          "output": 4.4
        }
      },
      {
        "id": "qwen3.7-plus",
        "displayName": "Qwen3.7 Plus",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.4,
          "output": 1.6
        }
      },
      {
        "id": "qwen3.7-max",
        "displayName": "Qwen3.7 Max",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 2.5,
          "output": 7.5
        }
      },
      {
        "id": "qwen3.6-flash",
        "displayName": "Qwen3.6 Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.25,
          "output": 1.5
        }
      },
      {
        "id": "qwen3.6-27b",
        "displayName": "Qwen3.6 27B",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.6,
          "output": 3.6
        }
      },
      {
        "id": "qwen3.6-35b-a3b",
        "displayName": "Qwen3.6 35B-A3B",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.375,
          "output": 2.25
        }
      }
    ]
  },
  {
    "id": "deepseek",
    "displayName": "DeepSeek",
    "group": "cn",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.deepseek.com/v1",
    "apiKeyUrl": "https://platform.deepseek.com/api_keys",
    "requiresApiKey": true,
    "defaultEnvVar": "DEEPSEEK_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "deepseek-flash",
        "displayName": "DeepSeek V4.1 Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "minimal": null,
          "low": "low",
          "medium": null,
          "high": "high",
          "xhigh": null,
          "max": "max"
        },
        "contextWindow": 1000000,
        "maxOutputTokens": 393216,
        "cost": {
          "input": 0.15,
          "output": 0.6
        }
      },
      {
        "id": "deepseek-v4-pro",
        "displayName": "DeepSeek V4 Pro",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 393216,
        "cost": {
          "input": 0.66,
          "output": 1.98
        }
      }
    ]
  },
  {
    "id": "moonshotai-cn",
    "displayName": "Moonshot AI (China)",
    "group": "cn",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.moonshot.cn/v1",
    "apiKeyUrl": "https://platform.moonshot.cn/console/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "MOONSHOT_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "kimi-k3.1-pro",
        "displayName": "Kimi K3.1 Pro",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 1.9437,
          "output": 10.1671
        }
      },
      {
        "id": "kimi-k3.1-pro-highspeed",
        "displayName": "Kimi K3.1 Pro Highspeed",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 3.8874,
          "output": 20.3342
        }
      },
      {
        "id": "kimi-k3",
        "displayName": "Kimi K3",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "cost": {
          "input": 2.9879,
          "output": 14.9395
        }
      },
      {
        "id": "kimi-k2.7-code",
        "displayName": "Kimi K2.7 Code",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 0.9711,
          "output": 4.0337
        }
      },
      {
        "id": "kimi-k2.7-code-highspeed",
        "displayName": "Kimi K2.7 Code HighSpeed",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 1.9421,
          "output": 8.0673
        }
      },
      {
        "id": "kimi-k2.6",
        "displayName": "Kimi K2.6",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 0.9711,
          "output": 4.0337
        }
      }
    ]
  },
  {
    "id": "zhipuai",
    "displayName": "Zhipu AI",
    "group": "cn",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://open.bigmodel.cn/api/paas/v4",
    "apiKeyUrl": "https://bigmodel.cn/usercenter/proj-mgmt/apikeys",
    "requiresApiKey": true,
    "defaultEnvVar": "ZHIPU_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "glm-5.3-flashx",
        "displayName": "GLM-5.3-FlashX",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.29879,
          "output": 1.04577
        }
      },
      {
        "id": "glm-5.3-flash",
        "displayName": "GLM-5.3-Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "minimal": null,
          "low": "low",
          "medium": null,
          "high": "high",
          "xhigh": null,
          "max": "max"
        },
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.11952,
          "output": 0.41831
        }
      },
      {
        "id": "glm-5.3",
        "displayName": "GLM-5.3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "minimal": null,
          "low": "low",
          "medium": null,
          "high": "high",
          "xhigh": null,
          "max": "max"
        },
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 1.19516,
          "output": 4.18306
        }
      },
      {
        "id": "glm-5.2",
        "displayName": "GLM-5.2",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "thinkingLevelMap": {
          "minimal": null,
          "low": null,
          "medium": null,
          "high": "high",
          "xhigh": null,
          "max": "max"
        },
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 1.19516,
          "output": 4.18306
        }
      },
      {
        "id": "glm-5.1",
        "displayName": "GLM-5.1",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 200000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.89637,
          "output": 3.58548
        }
      },
      {
        "id": "glm-5v-turbo",
        "displayName": "GLM-5V-Turbo",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 200000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.74698,
          "output": 3.28669
        }
      },
      {
        "id": "glm-5",
        "displayName": "GLM-5",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 204800,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.59758,
          "output": 2.68911
        }
      },
      {
        "id": "glm-4.7-flashx",
        "displayName": "GLM-4.7-FlashX",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 200000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.0747,
          "output": 0.44819
        }
      },
      {
        "id": "glm-4.7-flash",
        "displayName": "GLM-4.7-Flash",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 200000,
        "maxOutputTokens": 131072
      }
    ]
  },
  {
    "id": "siliconflow",
    "displayName": "SiliconFlow",
    "group": "cn",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.siliconflow.cn/v1",
    "apiKeyUrl": "https://cloud.siliconflow.cn/account/ak",
    "requiresApiKey": true,
    "defaultEnvVar": "SILICONFLOW_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "zai-org/GLM-5.3-Flash",
        "displayName": "GLM-5.3-Flash",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1049000,
        "maxOutputTokens": 262000,
        "cost": {
          "input": 0.15,
          "output": 0.5
        }
      },
      {
        "id": "zai-org/GLM-5.3",
        "displayName": "GLM-5.3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1049000,
        "maxOutputTokens": 262000,
        "cost": {
          "input": 1.4,
          "output": 4.4
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4-Flash-0731",
        "displayName": "DeepSeek V4 Flash 0731",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.22,
          "output": 0.66
        }
      },
      {
        "id": "meituan-longcat/LongCat-2.0",
        "displayName": "LongCat-2.0",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1049000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.75,
          "output": 2.95
        }
      },
      {
        "id": "zai-org/GLM-5.2",
        "displayName": "GLM-5.2",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1049000,
        "maxOutputTokens": 262000,
        "cost": {
          "input": 1.302,
          "output": 4.092
        }
      },
      {
        "id": "moonshotai/Kimi-K2.7-Code",
        "displayName": "Kimi K2.7 Code",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262144,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 0.85916,
          "output": 3.8
        }
      },
      {
        "id": "google/gemma-4-12B-it",
        "displayName": "Gemma 4 12B IT",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": false,
        "contextWindow": 262144,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 0.1,
          "output": 0.3
        }
      },
      {
        "id": "MiniMaxAI/MiniMax-M3",
        "displayName": "MiniMax-M3",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131000,
        "cost": {
          "input": 0.3,
          "output": 1.2
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4-Pro",
        "displayName": "DeepSeek V4 Pro",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 1.50162,
          "output": 3.135
        }
      },
      {
        "id": "deepseek-ai/DeepSeek-V4-Flash",
        "displayName": "DeepSeek V4 Flash",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 384000,
        "cost": {
          "input": 0.13,
          "output": 0.28
        }
      },
      {
        "id": "Qwen/Qwen3.6-27B",
        "displayName": "Qwen3.6 27B",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": false,
        "contextWindow": 262144,
        "maxOutputTokens": 262144,
        "cost": {
          "input": 0.3,
          "output": 3.2
        }
      },
      {
        "id": "moonshotai/Kimi-K2.6",
        "displayName": "moonshotai/Kimi-K2.6",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 262000,
        "maxOutputTokens": 262000,
        "cost": {
          "input": 0.77,
          "output": 3.4
        }
      }
    ]
  },
  {
    "id": "minimax-cn",
    "displayName": "MiniMax (minimax.cn)",
    "group": "cn",
    "kind": "chat",
    "protocol": "anthropic-messages",
    "baseUrl": "https://api.minimaxi.com/anthropic",
    "apiKeyUrl": "https://platform.minimaxi.com/user-center/basic-information/interface-key",
    "requiresApiKey": true,
    "defaultEnvVar": "MINIMAX_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "MiniMax-M3.1-Flash",
        "displayName": "MiniMax-M3.1-Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 524288,
        "cost": {
          "input": 0.1494,
          "output": 0.5976
        }
      },
      {
        "id": "MiniMax-M3",
        "displayName": "MiniMax-M3",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 524288,
        "cost": {
          "input": 0.3137,
          "output": 1.2549
        }
      }
    ]
  },
  {
    "id": "baidu",
    "displayName": "百度千帆（文心）",
    "group": "cn",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://qianfan.baidubce.com/v2",
    "apiKeyUrl": "https://console.bce.baidu.com/iam/#/iam/apikey",
    "requiresApiKey": true,
    "defaultEnvVar": "QIANFAN_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "ernie-5.1",
        "displayName": "ERNIE 5.1",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": false,
        "contextWindow": 131072,
        "maxOutputTokens": 65536
      },
      {
        "id": "ernie-5.0",
        "displayName": "ERNIE 5.0",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 131072,
        "maxOutputTokens": 65536
      }
    ]
  },
  {
    "id": "tencent",
    "displayName": "腾讯 TokenHub（混元）",
    "group": "cn",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://tokenhub.tencentmaas.com/v1",
    "apiKeyUrl": "https://console.cloud.tencent.com/tokenhub/apikey",
    "requiresApiKey": true,
    "defaultEnvVar": "TENCENT_TOKENHUB_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "hy4",
        "displayName": "Hy4",
        "supportsVision": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 0.834,
          "output": 2.501
        }
      },
      {
        "id": "hy4-preview",
        "displayName": "Hy4 preview",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1024000,
        "maxOutputTokens": 64000,
        "cost": {
          "input": 0.834,
          "output": 2.501
        }
      },
      {
        "id": "hy3",
        "displayName": "Hy3",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 256000,
        "maxOutputTokens": 128000
      },
      {
        "id": "hy3-preview",
        "displayName": "Hy3 preview",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 256000,
        "maxOutputTokens": 64000
      }
    ]
  },
  {
    "id": "bytedance",
    "displayName": "字节火山方舟（豆包）",
    "group": "cn",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://ark.cn-beijing.volces.com/api/v3",
    "apiKeyUrl": "https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey",
    "requiresApiKey": true,
    "defaultEnvVar": "ARK_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "doubao-seed-2-1-pro-260628",
        "displayName": "Seed 2.1 Pro",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1024000,
        "maxOutputTokens": 256000,
        "cost": {
          "input": 0.8906,
          "output": 4.45301
        }
      },
      {
        "id": "doubao-seed-character-260628",
        "displayName": "Seed Character",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 256000,
        "maxOutputTokens": 256000,
        "cost": {
          "input": 0.11875,
          "output": 0.29687
        }
      },
      {
        "id": "doubao-seed-evolving",
        "displayName": "Seed Evolving",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1024000,
        "maxOutputTokens": 256000,
        "cost": {
          "input": 0.8906,
          "output": 4.45301
        }
      },
      {
        "id": "doubao-seed-2-1-turbo-260628",
        "displayName": "Seed 2.1 Turbo",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 256000,
        "maxOutputTokens": 256000,
        "cost": {
          "input": 0.4453,
          "output": 2.22651
        }
      },
      {
        "id": "doubao-seed-2-0-mini-260428",
        "displayName": "Seed 2.0 Mini",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 256000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.02969,
          "output": 0.29687
        }
      },
      {
        "id": "doubao-seed-2-0-lite-260428",
        "displayName": "Seed 2.0 Lite",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 256000,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.08906,
          "output": 0.53436
        }
      }
    ]
  },
  {
    "id": "stepfun",
    "displayName": "StepFun (China)",
    "group": "cn",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.stepfun.com/v1",
    "apiKeyUrl": "https://platform.stepfun.com/interface-key",
    "requiresApiKey": true,
    "defaultEnvVar": "STEPFUN_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "step-5-preview",
        "displayName": "Step 5 Preview",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1000000,
        "maxOutputTokens": 65536,
        "cost": {
          "input": 1.04613,
          "output": 2.98895
        }
      },
      {
        "id": "step-3.7-flash",
        "displayName": "Step 3.7 Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 256000,
        "maxOutputTokens": 256000,
        "cost": {
          "input": 0.20175,
          "output": 1.21052
        }
      },
      {
        "id": "step-3.5-flash-2603",
        "displayName": "Step 3.5 Flash 2603",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 256000,
        "maxOutputTokens": 256000,
        "cost": {
          "input": 0.10461,
          "output": 0.31384
        }
      },
      {
        "id": "step-3.5-flash",
        "displayName": "Step 3.5 Flash",
        "supportsVision": false,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 256000,
        "maxOutputTokens": 256000,
        "cost": {
          "input": 0.10461,
          "output": 0.31384
        }
      },
      {
        "id": "stepaudio-2.5-asr",
        "displayName": "StepAudio 2.5 ASR",
        "supportsVision": false,
        "supportsTools": false,
        "supportsReasoning": false
      }
    ]
  },
  {
    "id": "infini",
    "displayName": "无问芯穹 Infini-AI",
    "group": "cn",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://cloud.infini-ai.com/maas/v1",
    "apiKeyUrl": "https://cloud.infini-ai.com/genstudio/model",
    "requiresApiKey": true,
    "defaultEnvVar": "INFINI_API_KEY",
    "hasLogo": true,
    "models": []
  },
  {
    "id": "xiaomi",
    "displayName": "小米 MiMo",
    "group": "cn",
    "kind": "chat",
    "protocol": "openai-completions",
    "baseUrl": "https://api.xiaomimimo.com/v1",
    "apiKeyUrl": "https://platform.xiaomimimo.com/#/console/api-keys",
    "requiresApiKey": true,
    "defaultEnvVar": "XIAOMI_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "mimo-v2.6-pro",
        "displayName": "MiMo-V2.6-Pro",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.435,
          "output": 0.87
        }
      },
      {
        "id": "mimo-v2.6-flash",
        "displayName": "MiMo-V2.6-Flash",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 0.14,
          "output": 0.28
        }
      },
      {
        "id": "mimo-v2.6-pro-ultraspeed",
        "displayName": "MiMo-V2.6-Pro-UltraSpeed",
        "supportsVision": true,
        "supportsVideo": true,
        "supportsTools": true,
        "supportsReasoning": true,
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "cost": {
          "input": 4.35,
          "output": 8.7
        }
      }
    ]
  },
  {
    "id": "siliconflow-rerank",
    "displayName": "硅基流动 SiliconFlow（重排）",
    "group": "rerank",
    "kind": "rerank",
    "protocol": "openai-completions",
    "baseUrl": "https://api.siliconflow.cn/v1",
    "apiKeyUrl": "https://cloud.siliconflow.cn/account/ak",
    "requiresApiKey": true,
    "defaultEnvVar": "SILICONFLOW_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "BAAI/bge-reranker-v2-m3",
        "displayName": "BGE Reranker v2 M3"
      },
      {
        "id": "Qwen/Qwen3-Reranker-8B",
        "displayName": "Qwen3 Reranker 8B"
      },
      {
        "id": "Qwen/Qwen3-Reranker-4B",
        "displayName": "Qwen3 Reranker 4B"
      },
      {
        "id": "Qwen/Qwen3-Reranker-0.6B",
        "displayName": "Qwen3 Reranker 0.6B"
      }
    ]
  },
  {
    "id": "jina-rerank",
    "displayName": "Jina（重排）",
    "group": "rerank",
    "kind": "rerank",
    "protocol": "openai-completions",
    "baseUrl": "https://api.jina.ai/v1",
    "apiKeyUrl": "https://jina.ai/api-dashboard/key-manager",
    "requiresApiKey": true,
    "defaultEnvVar": "JINA_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "jina-reranker-m0",
        "displayName": "Jina Reranker m0"
      },
      {
        "id": "jina-reranker-v2-base-multilingual",
        "displayName": "Jina Reranker v2 多语言"
      }
    ]
  },
  {
    "id": "modelscope-image",
    "displayName": "魔搭 ModelScope（生图）",
    "group": "image",
    "kind": "image",
    "protocol": "openai-completions",
    "baseUrl": "https://api-inference.modelscope.cn/v1",
    "apiKeyUrl": "https://modelscope.cn/my/myaccesstoken",
    "requiresApiKey": true,
    "defaultEnvVar": "MODELSCOPE_API_KEY",
    "hasLogo": true,
    "models": [
      {
        "id": "Qwen/Qwen-Image-2.1",
        "displayName": "Qwen Image 2.1",
        "imageApi": "modelscope-images"
      },
      {
        "id": "Qwen/Qwen-Image-2.1-Turbo",
        "displayName": "Qwen Image 2.1 Turbo",
        "imageApi": "modelscope-images"
      },
      {
        "id": "Tongyi-MAI/Z-Image",
        "displayName": "Z-Image",
        "imageApi": "modelscope-images"
      },
      {
        "id": "MiniMax/MiniMax-H3-Image",
        "displayName": "MiniMax H3 Image",
        "imageApi": "modelscope-images"
      }
    ]
  },
  {
    "id": "kling-video",
    "displayName": "可灵视频",
    "group": "video",
    "kind": "video",
    "videoApi": "kling-video",
    "protocol": "openai-completions",
    "baseUrl": "https://api-beijing.klingai.com",
    "apiKeyUrl": "https://klingai.com/dev/api-key",
    "requiresApiKey": true,
    "defaultEnvVar": "KLING_API_KEY",
    "hasLogo": false,
    "models": [
      {
        "id": "kling-4.5-preview",
        "displayName": "Kling 4.5 Preview（3–45 秒，480p / 1080p）"
      }
    ]
  },
  {
    "id": "builtin-stt",
    "displayName": "内置语音识别",
    "group": "stt",
    "kind": "stt",
    "protocol": "openai-completions",
    "baseUrl": "builtin:stt",
    "apiKeyUrl": "https://github.com/k2-fsa/sherpa-onnx",
    "requiresApiKey": false,
    "hasLogo": false,
    "models": [
      {
        "id": "zipformer-sensevoice",
        "displayName": "SenseVoice"
      }
    ]
  }
] as CatalogEntry[])
