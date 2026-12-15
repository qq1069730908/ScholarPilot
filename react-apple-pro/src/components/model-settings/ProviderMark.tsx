import { useState } from "react";
import {
  Box,
  Brain,
  Cloud,
  Cpu,
  Database,
  Grid3X3,
  Hexagon,
  Layers,
  Moon,
  Orbit,
  Plug,
  Server,
  Sparkles,
  Terminal,
  Triangle,
  Waves,
  Zap,
  type LucideIcon,
} from "lucide-react";
import anthropic from "../../assets/providers/anthropic.svg";
import azure from "../../assets/providers/azure-color.svg";
import bedrock from "../../assets/providers/bedrock-color.svg";
import deepseek from "../../assets/providers/deepseek-color.svg";
import edenai from "../../assets/providers/edenai.png";
import gemini from "../../assets/providers/gemini-color.svg";
import groq from "../../assets/providers/groq.svg";
import kimi from "../../assets/providers/kimi.svg";
import minimax from "../../assets/providers/minimax-color.svg";
import mistral from "../../assets/providers/mistral-color.svg";
import modelscope from "../../assets/providers/modelscope-color.svg";
import moonshot from "../../assets/providers/moonshot.svg";
import nvidia from "../../assets/providers/nvidia-color.svg";
import ollama from "../../assets/providers/ollama.svg";
import openai from "../../assets/providers/openai.svg";
import opencode from "../../assets/providers/opencode.png";
import openrouter from "../../assets/providers/openrouter.svg";
import orcarouter from "../../assets/providers/orcarouter.png";
import qwen from "../../assets/providers/qwen-color.svg";
import siliconflow from "../../assets/providers/siliconcloud-color.svg";
import volcengine from "../../assets/providers/volcengine-color.svg";
import xai from "../../assets/providers/xai.svg";
import zhipu from "../../assets/providers/zhipu-color.svg";

const logos = new Map<string, string>(
  Object.entries({
    anthropic,
    azure_openai: azure,
    bedrock,
    dashscope: qwen,
    deepseek,
    edenai,
    gemini,
    groq,
    huggingface: import.meta.env.BASE_URL + "catalog-logos/hugging-face.svg",
    kimi_coding: kimi,
    minimax,
    mistral,
    modelscope,
    moonshot,
    nvidia,
    ollama,
    openai,
    opencode,
    openrouter,
    orcarouter,
    siliconflow,
    volcengine,
    xai,
    zhipu,
  }),
);

// OpenCode plans, Codex, and the other variants share the marks of their providers.
const aliases = new Map(
  Object.entries({
    minimax_anthropic: "minimax",
    openai_codex: "openai",
    opencode_go: "opencode",
    opencode_zen: "opencode",
    volcengine_coding_plan: "volcengine",
    byteplus_coding_plan: "byteplus",
    "xai-grok": "xai",
    xai_grok: "xai",
  }),
);

// Symbol choices follow Nanobot's provider icon catalog when a brand image is unavailable.
const symbols = new Map<string, LucideIcon>(
  Object.entries({
    aihubmix: Triangle,
    ant_ling: Sparkles,
    anthropic: Brain,
    atomic_chat: Cpu,
    azure_openai: Cloud,
    bedrock: Database,
    byteplus: Cloud,
    dashscope: Cloud,
    deepseek: Waves,
    edenai: Layers,
    gemini: Sparkles,
    github_copilot: Terminal,
    groq: Cpu,
    huggingface: Layers,
    image_relay: Plug,
    keenable: Plug,
    kimi_coding: Moon,
    lm_studio: Cpu,
    longcat: Orbit,
    minimax: Zap,
    mistral: Orbit,
    modelscope: Layers,
    moonshot: Moon,
    novita: Cloud,
    nvidia: Zap,
    ollama: Cpu,
    openai: Brain,
    opencode: Terminal,
    openrouter: Sparkles,
    orcarouter: Waves,
    ovms: Server,
    qianfan: Database,
    siliconflow: Layers,
    skywork: Sparkles,
    stepfun: Box,
    vllm: Cpu,
    volcengine: Cloud,
    xai: Orbit,
    xiaomi_mimo: Cpu,
    zhipu: Grid3X3,
  }),
);

export function ProviderMark({ name }: { name?: string | null }) {
  const [failedLogo, setFailedLogo] = useState("");
  const key = name?.trim().toLowerCase() ?? "";
  const provider = aliases.get(key) ?? key;
  const logo = logos.get(provider);
  const Icon = symbols.get(provider) ?? Hexagon;
  const showLogo = logo && logo !== failedLogo;

  return (
    <span
      className="model-provider-mark"
      data-provider={key}
      data-brand={showLogo ? "true" : undefined}
      aria-hidden="true"
    >
      {showLogo ? (
        <img
          src={logo}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailedLogo(logo)}
        />
      ) : (
        <Icon size={22} strokeWidth={1.75} />
      )}
    </span>
  );
}
