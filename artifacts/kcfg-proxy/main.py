import json
import time
import uuid
import threading
import asyncio
from typing import Any, AsyncGenerator, Dict, List, Optional, Union

import httpx
import uvicorn
import aiofiles
from fastapi import FastAPI, HTTPException, Depends, Header
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from pydantic import BaseModel, Field

# Configuration
DEFAULT_REQUEST_TIMEOUT = 30.0

# Global variables
VALID_CLIENT_KEYS: set = set()
JETBRAINS_ACCOUNTS: list = []
current_account_index: int = 0
account_rotation_lock = asyncio.Lock()
skip_exhausted: bool = False
file_write_lock = asyncio.Lock()
models_data: Dict[str, Any] = {}
anthropic_model_mappings: Dict[str, str] = {}
model_aliases: Dict[str, str] = {}
http_client: Optional[httpx.AsyncClient] = None
usage_stats: Dict[str, Any] = {}
stats_write_lock = asyncio.Lock()

# Pydantic Models
class ChatMessage(BaseModel):
    role: str
    content: Optional[Union[str, List[Dict[str, Any]]]] = None
    reasoning_content: Optional[str] = None
    tool_calls: Optional[List[Dict[str, Any]]] = None
    tool_call_id: Optional[str] = None


class ChatCompletionRequest(BaseModel):
    model: str
    messages: List[ChatMessage]
    stream: bool = False
    temperature: Optional[float] = None
    max_tokens: Optional[int] = None
    top_p: Optional[float] = None
    tools: Optional[List[Dict[str, Any]]] = None
    stop: Optional[Union[str, List[str]]] = None


# --- Anthropic-Compatible Models ---


class AnthropicContentBlock(BaseModel):
    type: str
    text: Optional[str] = None
    tool_use_id: Optional[str] = None
    content: Optional[Union[str, List[Dict[str, Any]]]] = None
    id: Optional[str] = None
    name: Optional[str] = None
    input: Optional[Dict[str, Any]] = None


class AnthropicMessage(BaseModel):
    role: str
    content: Union[str, List[AnthropicContentBlock]]


class AnthropicTool(BaseModel):
    name: str
    description: Optional[str] = None
    input_schema: Dict[str, Any]


class AnthropicMessageRequest(BaseModel):
    model: str
    messages: List[AnthropicMessage]
    system: Optional[Union[str, List[Dict[str, Any]]]] = None
    max_tokens: int
    stream: bool = False
    temperature: Optional[float] = None
    top_p: Optional[float] = None
    tools: Optional[List[AnthropicTool]] = None
    stop_sequences: Optional[List[str]] = None
    thinking: Optional[Dict[str, Any]] = None
    output_config: Optional[Dict[str, Any]] = None


# --- Anthropic-Compatible Response Models ---


class AnthropicUsage(BaseModel):
    input_tokens: int
    output_tokens: int


class AnthropicResponseContent(BaseModel):
    type: str
    id: Optional[str] = None
    name: Optional[str] = None
    input: Optional[Dict[str, Any]] = None
    text: Optional[str] = None


class AnthropicResponseMessage(BaseModel):
    id: str
    type: str = "message"
    role: str = "assistant"
    model: str
    content: List[AnthropicResponseContent]
    stop_reason: Optional[str]
    stop_sequence: Optional[str] = None
    usage: AnthropicUsage


# --- End Anthropic Models ---


class ModelInfo(BaseModel):
    id: str
    object: str = "model"
    created: int
    owned_by: str


class ModelList(BaseModel):
    object: str = "list"
    data: List[ModelInfo]


class ChatCompletionChoice(BaseModel):
    message: ChatMessage
    index: int = 0
    finish_reason: str = "stop"


class ChatCompletionResponse(BaseModel):
    id: str = Field(default_factory=lambda: f"chatcmpl-{uuid.uuid4().hex}")
    object: str = "chat.completion"
    created: int = Field(default_factory=lambda: int(time.time()))
    model: str
    choices: List[ChatCompletionChoice]
    usage: Dict[str, int] = Field(
        default_factory=lambda: {
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "total_tokens": 0,
        }
    )


class StreamChoice(BaseModel):
    delta: Dict[str, Any] = Field(default_factory=dict)
    index: int = 0
    finish_reason: Optional[str] = None


class StreamResponse(BaseModel):
    id: str = Field(default_factory=lambda: f"chatcmpl-{uuid.uuid4().hex}")
    object: str = "chat.completion.chunk"
    created: int = Field(default_factory=lambda: int(time.time()))
    model: str
    choices: List[StreamChoice]


# FastAPI App
app = FastAPI(title="JetBrains AI OpenAI Compatible API")

# Add CORS middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Allows all origins
    allow_credentials=True,
    allow_methods=["*"],  # Allows all methods
    allow_headers=["*"],  # Allows all headers
)

security = HTTPBearer(auto_error=False)


# Helper functions
def _load_bundled_defaults() -> dict:
    """
    加载镜像内置的 models_default.json（在 /app/models_default.json，不在 volume 里）。
    每次重新构建镜像时都会更新，用于合并最新的默认映射规则。
    """
    for path in ["/app/models_default.json", "/app/proxy/models_default.json"]:
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {}


def resolve_model_alias(model_id: str) -> str:
    """将自定义模型别名解析为真实的 JetBrains profile ID"""
    return model_aliases.get(model_id, model_id)


# JetBrains profile ID → native Anthropic model ID
# Verified from /user/v5/llm/anthropic/v1/messages "Unsupported model" error list
JB_PROFILE_TO_NATIVE_ANTHROPIC = {
    "anthropic-claude-4-sonnet":   "claude-sonnet-4-20250514",
    "anthropic-claude-4.1-opus":   "claude-opus-4-1-20250805",
    "anthropic-claude-4-5-sonnet": "claude-sonnet-4-5-20250929",
    "anthropic-claude-4-5-haiku":  "claude-haiku-4-5-20251001",
    "anthropic-claude-4-5-opus":   "claude-opus-4-5-20251101",
    "anthropic-claude-4-6-opus":   "claude-opus-4-6",
    "anthropic-claude-4-6-sonnet": "claude-sonnet-4-6",
    "anthropic-claude-4-7-opus":   "claude-opus-4-7",
}

# Claude 3.x models that support thinking type="enabled" + budget_tokens
ANTHROPIC_EXTENDED_THINKING_MODELS = {
    "claude-sonnet-4-20250514",  # Claude 3.7 Sonnet
}

# Claude 4.x+ models that use thinking type="adaptive" + output_config effort
ANTHROPIC_ADAPTIVE_THINKING_MODELS = {
    "claude-opus-4-1-20250805",
    "claude-sonnet-4-5-20250929",
    "claude-haiku-4-5-20251001",
    "claude-opus-4-5-20251101",
    "claude-opus-4-6",
    "claude-sonnet-4-6",
    "claude-opus-4-7",
}


def load_models():
    """加载模型配置和映射规则，并自动合并镜像内置的最新默认映射"""
    global anthropic_model_mappings, model_aliases
    try:
        with open("models.json", "r", encoding="utf-8") as f:
            config = json.load(f)

        # 支持新格式（包含 models 和 anthropic_model_mappings）
        if isinstance(config, dict):
            if "models" in config:
                model_ids = config["models"]
                anthropic_model_mappings = config.get("anthropic_model_mappings", {})
                model_aliases = config.get("model_aliases", {})
            else:
                model_ids = []
                anthropic_model_mappings = {}
                print("警告: models.json 使用非标准格式，没有找到 models 字段")
        # 支持旧格式（仅包含模型列表）
        elif isinstance(config, list):
            model_ids = config
            anthropic_model_mappings = {}
            model_aliases = {}
            print("警告: models.json 使用旧格式，没有找到模型映射配置")
        else:
            print("错误: models.json 格式不正确")
            return {"data": []}

        # 合并内置默认映射规则（镜像里的新规则会自动补充进来，不覆盖用户自定义的规则）
        bundled = _load_bundled_defaults()
        bundled_mappings = bundled.get("anthropic_model_mappings", {}) if isinstance(bundled, dict) else {}
        if bundled_mappings:
            merged_count = 0
            for k, v in bundled_mappings.items():
                if k not in anthropic_model_mappings:
                    anthropic_model_mappings[k] = v
                    merged_count += 1
            if merged_count:
                print(f"从内置默认值合并了 {merged_count} 条新映射规则")
                # 将合并后的结果写回 models.json，持久化到 volume
                try:
                    save_config = dict(config) if isinstance(config, dict) else {"models": model_ids}
                    save_config["anthropic_model_mappings"] = anthropic_model_mappings
                    with open("models.json", "w", encoding="utf-8") as f:
                        json.dump(save_config, f, indent=2, ensure_ascii=False)
                except Exception as e:
                    print(f"写回合并后的 models.json 时出错: {e}")

        print(f"从 models.json 加载了 {len(anthropic_model_mappings)} 个模型映射规则")

        processed_models = []
        if isinstance(model_ids, list):
            for model_id in model_ids:
                if isinstance(model_id, str):
                    processed_models.append(
                        {
                            "id": model_id,
                            "object": "model",
                            "created": int(time.time()),
                            "owned_by": "jetbrains-ai",
                        }
                    )

        return {"data": processed_models}
    except Exception as e:
        print(f"加载 models.json 时出错: {e}")
        anthropic_model_mappings = {}
        return {"data": []}


async def _save_accounts_to_file():
    """将当前账户状态异步保存到文件"""
    async with file_write_lock:
        try:
            async with aiofiles.open("accounts.json", "w", encoding="utf-8") as f:
                await f.write(json.dumps(JETBRAINS_ACCOUNTS, indent=2))
        except Exception as e:
            print(f"保存 accounts.json 文件时出错: {e}")


# ── Usage stats helpers ──────────────────────────────────────────────────────

def _account_key(account: dict) -> str:
    """生成账户的唯一统计键"""
    if account.get("licenseId"):
        return f"license:{account['licenseId']}"
    jwt = account.get("jwt") or ""
    return f"jwt:{jwt[:16]}"


def _account_label(account: dict) -> str:
    if account.get("licenseId"):
        return account["licenseId"]
    jwt = account.get("jwt") or ""
    return f"JWT …{jwt[-8:]}" if len(jwt) > 8 else jwt


def _resolve_tool_call_id(tool_call_id: str, tool_id_map: Dict[str, str]) -> Optional[str]:
    """
    解析 tool_call_id 到函数名。
    某些客户端（Cline/Cursor 等）在并行工具调用时会将多个 ID 拼接成一个字符串
    （如 call_Axxxcall_Bxxxcall_Cxxx），需要拆分后逐一匹配。
    """
    if not tool_call_id:
        return None
    # 直接匹配
    if tool_call_id in tool_id_map:
        return tool_id_map[tool_call_id]
    # 拆分拼接的 ID（call_ + 32位十六进制）
    import re
    parts = re.findall(r'call_[0-9a-f]{32}', tool_call_id)
    for part in parts:
        if part in tool_id_map:
            return tool_id_map[part]
    return None


def load_usage_stats():
    """从 usage_stats.json 加载使用统计"""
    global usage_stats
    try:
        with open("usage_stats.json", "r", encoding="utf-8") as f:
            usage_stats = json.load(f)
    except FileNotFoundError:
        usage_stats = {}
    except Exception as e:
        print(f"加载 usage_stats.json 时出错: {e}")
        usage_stats = {}


async def _save_usage_stats():
    """将使用统计保存到 usage_stats.json"""
    async with stats_write_lock:
        try:
            async with aiofiles.open("usage_stats.json", "w", encoding="utf-8") as f:
                await f.write(json.dumps(usage_stats, indent=2))
        except Exception as e:
            print(f"保存 usage_stats.json 时出错: {e}")


async def _record_usage(account: dict, input_chars: int, output_chars: int, client_key: Optional[str] = None):
    """增加账户的调用统计并异步保存"""
    key = _account_key(account)
    if key not in usage_stats:
        usage_stats[key] = {
            "label": _account_label(account),
            "call_count": 0,
            "input_chars": 0,
            "output_chars": 0,
            "last_call_at": 0.0,
        }
    entry = usage_stats[key]
    entry["label"] = _account_label(account)
    entry["call_count"] += 1
    entry["input_chars"] += input_chars
    entry["output_chars"] += output_chars
    entry["last_call_at"] = time.time()

    # Per-client-key tracking
    if client_key:
        ckey = f"apikey:{client_key}"
        if ckey not in usage_stats:
            usage_stats[ckey] = {
                "label": client_key,
                "call_count": 0,
                "input_chars": 0,
                "output_chars": 0,
                "last_call_at": 0.0,
            }
        centry = usage_stats[ckey]
        centry["label"] = client_key
        centry["call_count"] += 1
        centry["input_chars"] += input_chars
        centry["output_chars"] += output_chars
        centry["last_call_at"] = time.time()

    asyncio.create_task(_save_usage_stats())


def _chars_to_tokens(chars: int) -> int:
    """将字符数估算为 token 数（中英混合约 3 字符/token）"""
    return max(1, round(chars / 3))


async def _tracking_stream(
    stream: AsyncGenerator[str, None],
    account: dict,
    input_chars: int,
    client_key: Optional[str] = None,
    stream_id: Optional[str] = None,
    model_name: Optional[str] = None,
) -> AsyncGenerator[str, None]:
    """包装 openai SSE 流，在结束时记录 token 使用统计并注入 usage chunk"""
    output_chars = 0
    try:
        async for line in stream:
            if line.startswith("data: ") and line.strip() != "data: [DONE]":
                try:
                    data = json.loads(line[6:])
                    if data.get("choices"):
                        delta = data["choices"][0].get("delta", {})
                        if delta.get("content"):
                            output_chars += len(delta["content"])
                        if delta.get("reasoning_content"):
                            output_chars += len(delta["reasoning_content"])
                except Exception:
                    pass
            if line.strip() == "data: [DONE]":
                # 在 [DONE] 之前注入带 usage 的最终块
                prompt_tokens = _chars_to_tokens(input_chars)
                completion_tokens = _chars_to_tokens(output_chars)
                usage_chunk = {
                    "id": stream_id or f"chatcmpl-{uuid.uuid4().hex}",
                    "object": "chat.completion.chunk",
                    "created": int(time.time()),
                    "model": model_name or "",
                    "choices": [],
                    "usage": {
                        "prompt_tokens": prompt_tokens,
                        "completion_tokens": completion_tokens,
                        "total_tokens": prompt_tokens + completion_tokens,
                    },
                }
                yield f"data: {json.dumps(usage_chunk)}\n\n"
            yield line
    finally:
        await _record_usage(account, input_chars, output_chars, client_key)


def _request_input_chars(messages: list) -> int:
    """估算请求消息的字符数"""
    total = 0
    for m in messages:
        c = m.content if isinstance(m, object) and hasattr(m, "content") else (m.get("content") if isinstance(m, dict) else "")
        if isinstance(c, str):
            total += len(c)
        elif isinstance(c, list):
            for item in c:
                if isinstance(item, dict) and item.get("type") == "text":
                    total += len(item.get("text", ""))
    return total


def load_client_api_keys():
    """加载客户端 API 密钥"""
    global VALID_CLIENT_KEYS
    try:
        with open("client_api_keys.json", "r", encoding="utf-8") as f:
            keys = json.load(f)
            if not isinstance(keys, list):
                print("警告: client_api_keys.json 应包含密钥列表")
                VALID_CLIENT_KEYS = set()
                return
            VALID_CLIENT_KEYS = set(keys)
            if not VALID_CLIENT_KEYS:
                print("警告: client_api_keys.json 为空")
            else:
                print(f"成功加载 {len(VALID_CLIENT_KEYS)} 个客户端 API 密钥")
    except FileNotFoundError:
        print("错误: 未找到 client_api_keys.json")
        VALID_CLIENT_KEYS = set()
    except Exception as e:
        print(f"加载 client_api_keys.json 时出错: {e}")
        VALID_CLIENT_KEYS = set()


def load_jetbrains_accounts():
    """加载 JetBrains AI 认证信息"""
    global JETBRAINS_ACCOUNTS
    try:
        with open("accounts.json", "r", encoding="utf-8") as f:
            accounts_data = json.load(f)

        if not isinstance(accounts_data, list):
            print("警告: accounts.json 格式不正确，应为对象列表")
            JETBRAINS_ACCOUNTS = []
            return

        processed_accounts = []
        for account in accounts_data:
            entry = {
                "licenseId": account.get("licenseId"),
                "authorization": account.get("authorization"),
                "jwt": account.get("jwt"),
                "last_updated": account.get("last_updated", 0),
                "has_quota": account.get("has_quota", True),
                "last_quota_check": account.get("last_quota_check", 0),
                "enabled": account.get("enabled", True),
                "auto_disabled": account.get("auto_disabled", False),
                "daily_used": account.get("daily_used"),
                "daily_total": account.get("daily_total"),
            }
            # 保留额外字段，避免写回时丢失
            for key in ("email", "refresh_token", "id_token_expires_at", "quota_until"):
                if key in account:
                    entry[key] = account[key]
            processed_accounts.append(entry)

        JETBRAINS_ACCOUNTS = processed_accounts
        if not JETBRAINS_ACCOUNTS:
            print("警告: accounts.json 中未找到有效的认证信息")
        else:
            print(f"成功加载 {len(JETBRAINS_ACCOUNTS)} 个 JetBrains AI 账户")

    except FileNotFoundError:
        print("错误: 未找到 accounts.json 文件")
        JETBRAINS_ACCOUNTS = []
    except Exception as e:
        print(f"加载 accounts.json 时出错: {e}")
        JETBRAINS_ACCOUNTS = []


def get_model_item(model_id: str) -> Optional[Dict]:
    """根据模型ID获取模型配置"""
    for model in models_data.get("data", []):
        if model.get("id") == model_id:
            return model
    return None


def smart_map_anthropic_model(model_name: str) -> Optional[str]:
    """
    智能映射 Anthropic 模型名到 JetBrains 模型名。
    优先级：
      1. anthropic_model_mappings 精确匹配（调用前已处理）
      2. 直接作为 JetBrains 模型 ID 存在
      3. 按关键词（opus/sonnet/haiku）找最佳 JetBrains Claude 模型
      4. 兜底：取第一个可用的 Claude 模型
    """
    available_ids = [m.get("id", "") for m in models_data.get("data", [])]

    # 已是合法 JetBrains 模型，直接用
    if model_name in available_ids:
        return model_name

    name_lower = model_name.lower()

    # 关键词优先级：opus > sonnet > haiku
    if "opus" in name_lower:
        keywords = ["opus"]
    elif "haiku" in name_lower:
        keywords = ["haiku", "sonnet"]
    else:
        keywords = ["sonnet", "haiku"]  # sonnet 作为默认

    claude_models = [m for m in available_ids if "claude" in m.lower() and "anthropic" in m.lower()]

    for kw in keywords:
        for m in claude_models:
            if kw in m.lower():
                return m

    # 兜底：任意一个 claude 模型
    if claude_models:
        return claude_models[0]

    return None


async def authenticate_client(
    auth: Optional[HTTPAuthorizationCredentials] = Depends(security),
) -> str:
    """客户端认证 (OpenAI-style)"""
    if not VALID_CLIENT_KEYS:
        raise HTTPException(status_code=503, detail="服务不可用: 未配置客户端 API 密钥")

    if not auth or not auth.credentials:
        raise HTTPException(
            status_code=401,
            detail="需要在 Authorization header 中提供 API 密钥",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if auth.credentials not in VALID_CLIENT_KEYS:
        raise HTTPException(status_code=403, detail="无效的客户端 API 密钥")

    return auth.credentials


async def authenticate_any_client(
    auth: Optional[HTTPAuthorizationCredentials] = Depends(security),
    api_key: Optional[str] = Header(None, alias="x-api-key"),
) -> str:
    """客户端认证 (支持 OpenAI 和 Anthropic 风格)"""
    if not VALID_CLIENT_KEYS:
        raise HTTPException(status_code=503, detail="服务不可用: 未配置客户端 API 密钥")

    # 优先检查 x-api-key
    if api_key:
        if api_key in VALID_CLIENT_KEYS:
            return api_key
        else:
            raise HTTPException(
                status_code=403, detail="无效的客户端 API 密钥 (x-api-key)"
            )

    # 其次检查 Authorization header
    if auth and auth.credentials:
        if auth.credentials in VALID_CLIENT_KEYS:
            return auth.credentials
        else:
            raise HTTPException(
                status_code=403, detail="无效的客户端 API 密钥 (Bearer token)"
            )

    # 如果两者都未提供
    raise HTTPException(
        status_code=401,
        detail="需要在 Authorization header (Bearer) 或 x-api-key header 中提供 API 密钥",
        headers={"WWW-Authenticate": "Bearer"},
    )


async def authenticate_anthropic_client(
    api_key: Optional[str] = Header(None, alias="x-api-key"),
) -> str:
    """客户端认证 (Anthropic-style)"""
    if not VALID_CLIENT_KEYS:
        raise HTTPException(status_code=503, detail="服务不可用: 未配置客户端 API 密钥")

    if not api_key:
        raise HTTPException(
            status_code=401,
            detail="需要在 x-api-key header 中提供 API 密钥",
        )

    if api_key not in VALID_CLIENT_KEYS:
        raise HTTPException(status_code=403, detail="无效的客户端 API 密钥")

    return api_key


async def _check_quota(account: dict):
    """检查指定账户的配额"""
    if not http_client:
        raise HTTPException(status_code=500, detail="HTTP 客户端未初始化")

    # 对于基于许可证的账户，如果 JWT 不存在，则先刷新
    if not account.get("jwt") and account.get("licenseId"):
        await _refresh_jetbrains_jwt(account)

    if not account.get("jwt"):
        account["has_quota"] = False
        return

    try:
        headers = {
            "User-Agent": "ktor-client",
            "Content-Length": "0",
            "Accept-Charset": "UTF-8",
            "grazie-agent": '{"name":"aia:pycharm","version":"251.26094.80.13:251.26094.141"}',
            "grazie-authenticate-jwt": account["jwt"],
        }

        max_retries = 3
        for attempt in range(max_retries):
            response = await http_client.post(
                "https://api.jetbrains.ai/user/v5/quota/get", headers=headers, timeout=10.0
            )

            if response.status_code == 401 and account.get("licenseId") and attempt == 0:
                print(f"JWT for {account['licenseId']} expired, refreshing...")
                await _refresh_jetbrains_jwt(account)
                headers["grazie-authenticate-jwt"] = account["jwt"]
                continue

            if response.status_code == 429:
                retry_after = int(response.headers.get("Retry-After", 5))
                wait = min(retry_after, 60)
                print(f"[quota] 429 rate limited, waiting {wait}s (attempt {attempt + 1}/{max_retries})")
                await asyncio.sleep(wait)
                continue

            break
        else:
            raise Exception("Max retries exceeded due to 429")

        response.raise_for_status()
        quota_data = response.json()

        quota_current = quota_data.get("current", {})
        daily_used = float(quota_current.get("current", {}).get("amount", 0))
        daily_total = float(quota_current.get("maximum", {}).get("amount", 0))
        has_quota = daily_used < daily_total and daily_total > 0
        account["has_quota"] = has_quota
        account["daily_used"] = daily_used
        account["daily_total"] = daily_total
        account["quota_until"] = quota_current.get("until")
        if not has_quota:
            account["enabled"] = False
            account["auto_disabled"] = True
            print(f"Account {account.get('licenseId') or 'with static JWT'} has no quota, auto-disabled.")
        else:
            if account.get("auto_disabled"):
                account["enabled"] = True
                account["auto_disabled"] = False
                print(f"Account {account.get('licenseId') or 'with static JWT'} quota restored, auto-enabled.")

    except Exception as e:
        print(f"Error checking quota for account: {e}")
        # On transient error (network, timeout, etc.) keep the previous quota state
        # so a single failed check doesn't disable a working account.
        # Only mark as False if we've never successfully checked before.
        if "has_quota" not in account:
            account["has_quota"] = True  # optimistic default on first failure
    finally:
        account["last_quota_check"] = time.time()
        await _save_accounts_to_file()


async def _refresh_jetbrains_jwt(account: dict):
    """使用 licenseId 和 authorization 刷新 JWT"""
    if not http_client:
        raise HTTPException(status_code=500, detail="HTTP 客户端未初始化")

    print(f"正在为 licenseId {account['licenseId']} 刷新 JWT...")
    try:
        raw_auth = account["authorization"] or ""
        if raw_auth.lower().startswith("bearer "):
            raw_auth = raw_auth[7:]
        grazie_agent = account.get("grazieAgent") or '{"name":"aia:pycharm","version":"251.26094.80.13:251.26094.141"}'
        headers = {
            "User-Agent": "ktor-client",
            "Content-Type": "application/json",
            "Accept-Charset": "UTF-8",
            "authorization": f"Bearer {raw_auth}",
            "grazie-agent": grazie_agent,
        }
        # Merge any extra headers the account config specifies
        for k, v in (account.get("extraRefreshHeaders") or {}).items():
            headers[k] = v

        payload = {"licenseId": account["licenseId"]}
        # Merge any extra body fields the account config specifies
        for k, v in (account.get("extraRefreshBody") or {}).items():
            payload[k] = v

        jwt_url = account.get("jwtRefreshUrl") or "https://api.jetbrains.ai/auth/jetbrains-jwt/provide-access/license/v2"
        response = await http_client.post(
            jwt_url,
            json=payload,
            headers=headers,
            timeout=DEFAULT_REQUEST_TIMEOUT,
        )
        response.raise_for_status()

        data = response.json()
        # NOTE: JetBrains deprecated the `state` field (see grazie-deprecated-info header).
        # A token is returned for all valid accounts regardless of state value.
        # We accept the token whenever it is present.
        if "token" in data:
            account["jwt"] = data["token"]
            account["last_updated"] = time.time()
            state = data.get("state", "UNKNOWN")
            print(f"成功刷新 licenseId {account['licenseId']} 的 JWT (state={state}, note: state字段已废弃)")
            await _save_accounts_to_file()
        else:
            print(f"刷新 JWT 失败: 响应中无 token 字段, state={data.get('state')}")
            raise HTTPException(status_code=500, detail=f"刷新 JWT 失败: 响应中无 token: {data}")

    except httpx.HTTPStatusError as e:
        print(f"刷新 JWT 时 HTTP 错误: {e.response.status_code} {e.response.text}")
        raise HTTPException(
            status_code=e.response.status_code,
            detail=f"刷新 JWT 失败: {e.response.text}",
        )
    except Exception as e:
        print(f"刷新 JWT 时发生未知错误: {e}")
        raise HTTPException(status_code=500, detail=f"刷新 JWT 时发生未知错误: {e}")


async def get_next_jetbrains_account() -> dict:
    """轮询获取下一个有配额的 JetBrains 账户"""
    global current_account_index

    if not JETBRAINS_ACCOUNTS:
        raise HTTPException(status_code=503, detail="服务不可用: 未配置 JetBrains 账户")

    async with account_rotation_lock:
        n = len(JETBRAINS_ACCOUNTS)
        if current_account_index >= n:
            print(f"[DEBUG] index {current_account_index} out of bounds (len={n}), resetting to 0")
            current_account_index = 0
        start_index = current_account_index
        for _ in range(n):
            account = JETBRAINS_ACCOUNTS[current_account_index]
            current_account_index = (current_account_index + 1) % len(
                JETBRAINS_ACCOUNTS
            )

            # 跳过被手动禁用的账户（auto_disabled 的继续检查配额）
            if not account.get("enabled", True) and not account.get("auto_disabled"):
                continue

            # skip_exhausted 模式：已知无配额的账户直接跳过，不再主动重查
            if skip_exhausted and account.get("has_quota") is False:
                continue

            # 如果状态是 stale，检查配额
            # - has_quota=True: recheck every 1 hour
            # - has_quota=False: recheck every 10 minutes (transient errors should recover)
            last_check = account.get("last_quota_check", 0)
            elapsed = time.time() - last_check
            recheck_interval = 3600 if account.get("has_quota", True) else 600
            is_quota_stale = elapsed > recheck_interval
            if is_quota_stale:
                await _check_quota(account)

            if account.get("has_quota"):
                # 如果是基于许可证的账户，检查 JWT 是否需要刷新
                if account.get("licenseId"):
                    is_jwt_stale = (
                        time.time() - account.get("last_updated", 0) > 12 * 3600
                    )
                    if not account.get("jwt") or is_jwt_stale:
                        await _refresh_jetbrains_jwt(account)
                        # 刷新 JWT 后可能需要重新检查配额
                        if not account.get("has_quota"):
                            await _check_quota(account)
                            if not account.get("has_quota"):
                                continue

                if account.get("jwt"):
                    return account

        # 循环完成，没有找到可用的账户
        raise HTTPException(status_code=429, detail="所有 JetBrains 账户均已超出配额或无效")


# FastAPI 生命周期事件
async def _quota_refresh_loop():
    """后台任务：每15分钟主动刷新一次所有账户的配额"""
    await asyncio.sleep(60)  # 启动后等60秒再开始，避免冷启动期冲突
    while True:
        try:
            if JETBRAINS_ACCOUNTS:
                print("[quota-loop] 开始定时配额刷新...")
                for i, acc in enumerate(JETBRAINS_ACCOUNTS):
                    if acc.get("enabled") is False and not acc.get("auto_disabled"):
                        continue
                    if i > 0:
                        await asyncio.sleep(1.0)
                    try:
                        await _check_quota(acc)
                    except Exception as e:
                        print(f"[quota-loop] 账户 {acc.get('licenseId') or 'jwt'} 刷新失败: {e}")
                print("[quota-loop] 定时配额刷新完成")
        except Exception as e:
            print(f"[quota-loop] 循环出错: {e}")
        await asyncio.sleep(900)  # 每15分钟刷新一次


@app.on_event("startup")
async def startup():
    global models_data, http_client
    models_data = load_models()
    load_client_api_keys()
    load_jetbrains_accounts()
    load_usage_stats()
    http_client = httpx.AsyncClient(timeout=None)
    asyncio.create_task(_quota_refresh_loop())
    print("JetBrains AI OpenAI Compatible API 服务器已启动")


@app.on_event("shutdown")
async def shutdown():
    global http_client
    if http_client:
        await http_client.aclose()


@app.post("/admin/reload-config")
async def reload_config():
    """重新加载所有配置文件（由管理面板调用）"""
    global models_data
    models_data = load_models()
    load_client_api_keys()
    load_jetbrains_accounts()
    return {"success": True, "message": "配置已重新加载"}


@app.post("/admin/skip-exhausted")
async def set_skip_exhausted(body: dict):
    """设置是否跳过已耗尽配额的账户（不持久化，重启后重置）"""
    global skip_exhausted
    skip_exhausted = bool(body.get("enabled", False))
    return {"success": True, "skip_exhausted": skip_exhausted}


@app.get("/admin/skip-exhausted")
async def get_skip_exhausted():
    return {"skip_exhausted": skip_exhausted}


@app.post("/admin/refresh-quota")
async def refresh_all_quota():
    """刷新所有账户的配额数据"""
    results = []
    for i, acc in enumerate(JETBRAINS_ACCOUNTS):
        if acc.get("enabled") is False and not acc.get("auto_disabled"):
            continue
        if i > 0:
            await asyncio.sleep(1.0)
        try:
            await _check_quota(acc)
            results.append({
                "licenseId": acc.get("licenseId") or "jwt",
                "has_quota": acc.get("has_quota"),
                "daily_used": acc.get("daily_used"),
                "daily_total": acc.get("daily_total"),
            })
        except Exception as e:
            results.append({"licenseId": acc.get("licenseId") or "jwt", "error": str(e)})
    await _save_accounts_to_file()
    return {"success": True, "results": results}


# API 端点
@app.get("/v1/models", response_model=ModelList)
async def list_models(_client_key: str = Depends(authenticate_any_client)):
    """列出可用模型"""
    model_list = [
        ModelInfo(
            id=model.get("id", ""),
            created=model.get("created", int(time.time())),
            owned_by=model.get("owned_by", "jetbrains-ai"),
        )
        for model in models_data.get("data", [])
    ]
    return ModelList(data=model_list)


async def openai_stream_adapter(
    api_stream_generator: AsyncGenerator[str, None],
    model_name: str,
    tools: Optional[List[Dict[str, Any]]],
) -> AsyncGenerator[str, None]:
    """将 JetBrains API 的流转换为 OpenAI 格式的 SSE"""
    stream_id = f"chatcmpl-{uuid.uuid4().hex}"
    first_chunk_sent = False

    # 流式函数调用状态：JetBrains 第一个 FunctionCall 事件有 name，
    # 后续参数 delta 事件 name=None，需要跨块追踪当前调用。
    current_func_id: Optional[str] = None
    current_func_tool_index: int = 0

    try:
        async for line in api_stream_generator:
            if not line or line == "data: end":
                continue

            if line.startswith("data: "):
                try:
                    data = json.loads(line[6:])
                    event_type = data.get("type")

                    if event_type == "Thinking":
                        thinking_content = data.get("content", "")
                        if thinking_content:
                            if not first_chunk_sent:
                                delta_payload = {"role": "assistant", "reasoning_content": thinking_content}
                                first_chunk_sent = True
                            else:
                                delta_payload = {"reasoning_content": thinking_content}
                            stream_resp = StreamResponse(
                                id=stream_id,
                                model=model_name,
                                choices=[StreamChoice(delta=delta_payload)],
                            )
                            yield f"data: {stream_resp.model_dump_json()}\n\n"

                    elif event_type == "Content":
                        content = data.get("content", "")
                        if not content:
                            continue

                        delta_payload = {}
                        if not first_chunk_sent:
                            delta_payload = {"role": "assistant", "content": content}
                            first_chunk_sent = True
                        else:
                            delta_payload = {"content": content}

                        stream_resp = StreamResponse(
                            id=stream_id,
                            model=model_name,
                            choices=[StreamChoice(delta=delta_payload)],
                        )
                        yield f"data: {stream_resp.model_dump_json()}\n\n"

                    elif event_type == "FunctionCall":
                        func_name = data.get("name") or None
                        func_content = data.get("content") or ""

                        if func_name:
                            # 第一块：有函数名，开启新的工具调用
                            current_func_tool_index = 0
                            if tools:
                                for _tid, _tool in enumerate(tools):
                                    if _tool.get("name") == func_name:
                                        current_func_tool_index = _tid
                                        break
                            current_func_id = f"call_{uuid.uuid4().hex}"
                            delta_payload = {
                                "tool_calls": [
                                    {
                                        "index": current_func_tool_index,
                                        "id": current_func_id,
                                        "function": {
                                            "name": func_name,
                                            "arguments": func_content,
                                        },
                                        "type": "function",
                                    }
                                ]
                            }
                        else:
                            # 后续分块：参数 delta，追加到当前工具调用
                            if current_func_id is None:
                                # 没有活跃的函数调用，跳过（不应发生）
                                continue
                            delta_payload = {
                                "tool_calls": [
                                    {
                                        "index": current_func_tool_index,
                                        "function": {"arguments": func_content},
                                    }
                                ]
                            }

                        stream_resp = StreamResponse(
                            id=stream_id,
                            model=model_name,
                            choices=[StreamChoice(delta=delta_payload)],
                        )
                        yield f"data: {stream_resp.model_dump_json()}\n\n"

                    elif event_type == "FinishMetadata":
                        # 如果有函数调用，finish_reason 应为 tool_calls 而非 stop
                        finish_reason = "tool_calls" if current_func_id is not None else "stop"
                        final_resp = StreamResponse(
                            id=stream_id,
                            model=model_name,
                            choices=[StreamChoice(delta={}, finish_reason=finish_reason)],
                        )
                        yield f"data: {final_resp.model_dump_json()}\n\n"
                        break
                    else:
                        if event_type and event_type not in ("FinishMetadata",):
                            print(f"[stream_adapter] 未知事件类型: {event_type}, data: {str(data)[:300]}")
                            debug_payload = {"reasoning_content": f"[DEBUG event_type={event_type}] {json.dumps(data)[:500]}"}
                            yield f"data: {json.dumps({'id': stream_id, 'object': 'chat.completion.chunk', 'model': model_name, 'choices': [{'delta': debug_payload, 'index': 0, 'finish_reason': None}]})}\n\n"
                except json.JSONDecodeError:
                    print(f"警告: 无法解析的 JSON 行: {line}")
                    continue

        yield "data: [DONE]\n\n"

    except Exception as e:
        print(f"流式适配器错误: {e}")
        error_resp = StreamResponse(
            id=stream_id,
            model=model_name,
            choices=[
                StreamChoice(
                    delta={"role": "assistant", "content": f"内部错误: {str(e)}"},
                    index=0,
                    finish_reason="stop",
                )
            ],
        )
        yield f"data: {error_resp.model_dump_json()}\n\n"
        yield "data: [DONE]\n\n"


async def aggregate_stream_for_non_stream_response(
    openai_sse_stream: AsyncGenerator[str, None], model_name: str
) -> ChatCompletionResponse:
    """聚合流式响应为完整响应"""
    content_parts = []
    reasoning_parts = []
    tool_calls_map = {}
    final_finish_reason = "stop"
    final_usage: Optional[Dict[str, int]] = None

    async for sse_line in openai_sse_stream:
        if sse_line.startswith("data: ") and sse_line.strip() != "data: [DONE]":
            try:
                data = json.loads(sse_line[6:].strip())
                # Capture usage chunk (it has empty choices but a usage field)
                if data.get("usage") and not data.get("choices"):
                    final_usage = data["usage"]
                    continue
                if not data.get("choices"):
                    continue

                choice = data["choices"][0]
                delta = choice.get("delta", {})

                if choice.get("finish_reason"):
                    final_finish_reason = choice.get("finish_reason")

                if delta.get("content"):
                    content_parts.append(delta["content"])

                if delta.get("reasoning_content"):
                    reasoning_parts.append(delta["reasoning_content"])

                if "tool_calls" in delta:
                    for tc_chunk in delta["tool_calls"]:
                        idx = tc_chunk["index"]
                        if idx not in tool_calls_map:
                            tool_calls_map[idx] = {
                                "type": "function",
                                "function": {"name": "", "arguments": ""},
                            }

                        if tc_chunk.get("id"):
                            tool_calls_map[idx]["id"] = tc_chunk["id"]

                        func_chunk = tc_chunk.get("function", {})
                        if func_chunk.get("name"):
                            tool_calls_map[idx]["function"]["name"] = func_chunk["name"]
                        if func_chunk.get("arguments"):
                            tool_calls_map[idx]["function"]["arguments"] += func_chunk[
                                "arguments"
                            ]
            except json.JSONDecodeError:
                print(f"警告: 聚合时无法解析的 JSON 行: {sse_line}")

    final_tool_calls = []
    for k, v in sorted(tool_calls_map.items()):
        if "id" not in v:
            v["id"] = f"call_{uuid.uuid4().hex}"
        final_tool_calls.append(v)

    full_content = "".join(content_parts) or None
    full_reasoning = "".join(reasoning_parts) or None

    if final_tool_calls:
        message = ChatMessage(
            role="assistant",
            content=full_content,
            reasoning_content=full_reasoning,
            tool_calls=final_tool_calls,
        )
        final_finish_reason = "tool_calls"
    else:
        message = ChatMessage(
            role="assistant",
            content=full_content,
            reasoning_content=full_reasoning,
        )

    response = ChatCompletionResponse(
        model=model_name,
        choices=[
            ChatCompletionChoice(
                message=message,
                finish_reason=final_finish_reason,
            )
        ],
    )
    if final_usage:
        response.usage = final_usage
    return response


def extract_text_content(content: Optional[Union[str, List[Dict[str, Any]]]]) -> str:
    """从消息内容中提取文本内容"""
    if isinstance(content, str):
        return content
    elif isinstance(content, list):
        # 处理多模态消息格式，提取所有文本内容
        text_parts = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                text_parts.append(item.get("text", ""))
        return " ".join(text_parts)
    return ""


async def anthropic_native_sse_to_openai_stream_adapter(
    sse_generator: AsyncGenerator[str, None],
    model_name: str,
) -> AsyncGenerator[str, None]:
    """将原生 Anthropic SSE 流转换为 OpenAI chat completion 流格式。
    thinking_delta → reasoning_content，text_delta → content，tool_use → tool_calls。"""
    stream_id = f"chatcmpl-{uuid.uuid4().hex}"
    first_chunk_sent = False
    _finish_reason_map = {"end_turn": "stop", "max_tokens": "length", "tool_use": "tool_calls"}

    # Track per-block-index info: maps Anthropic block index → OpenAI tool_call index
    tool_blocks: Dict[int, Dict[str, Any]] = {}  # block_idx → {tc_index, id, name}
    next_tc_index = 0

    async for line in sse_generator:
        line = line.strip()
        if not line or not line.startswith("data:"):
            continue
        data_str = line[5:].strip()
        if data_str == "[DONE]":
            break
        try:
            data = json.loads(data_str)
        except json.JSONDecodeError:
            continue

        event_type = data.get("type")

        if event_type == "content_block_start":
            block_idx = data.get("index", 0)
            content_block = data.get("content_block", {})
            if content_block.get("type") == "tool_use":
                tc_index = next_tc_index
                next_tc_index += 1
                tool_blocks[block_idx] = {
                    "tc_index": tc_index,
                    "id": content_block.get("id"),
                    "name": content_block.get("name"),
                }
                tc_chunk = {
                    "index": tc_index,
                    "id": content_block.get("id"),
                    "type": "function",
                    "function": {
                        "name": content_block.get("name"),
                        "arguments": "",
                    },
                }
                if not first_chunk_sent:
                    chunk_delta = {"role": "assistant", "tool_calls": [tc_chunk]}
                    first_chunk_sent = True
                else:
                    chunk_delta = {"tool_calls": [tc_chunk]}
                stream_resp = StreamResponse(
                    id=stream_id,
                    model=model_name,
                    choices=[StreamChoice(delta=chunk_delta)],
                )
                yield f"data: {stream_resp.model_dump_json()}\n\n"

        elif event_type == "content_block_delta":
            block_idx = data.get("index", 0)
            delta = data.get("delta", {})
            delta_type = delta.get("type")

            if delta_type == "thinking_delta":
                thinking_text = delta.get("thinking", "")
                if thinking_text:
                    if not first_chunk_sent:
                        chunk_delta = {"role": "assistant", "reasoning_content": thinking_text}
                        first_chunk_sent = True
                    else:
                        chunk_delta = {"reasoning_content": thinking_text}
                    stream_resp = StreamResponse(
                        id=stream_id,
                        model=model_name,
                        choices=[StreamChoice(delta=chunk_delta)],
                    )
                    yield f"data: {stream_resp.model_dump_json()}\n\n"

            elif delta_type == "text_delta":
                text = delta.get("text", "")
                if text:
                    if not first_chunk_sent:
                        chunk_delta = {"role": "assistant", "content": text}
                        first_chunk_sent = True
                    else:
                        chunk_delta = {"content": text}
                    stream_resp = StreamResponse(
                        id=stream_id,
                        model=model_name,
                        choices=[StreamChoice(delta=chunk_delta)],
                    )
                    yield f"data: {stream_resp.model_dump_json()}\n\n"

            elif delta_type == "input_json_delta":
                partial = delta.get("partial_json", "")
                if partial and block_idx in tool_blocks:
                    tc_chunk = {
                        "index": tool_blocks[block_idx]["tc_index"],
                        "function": {"arguments": partial},
                    }
                    chunk_delta = {"tool_calls": [tc_chunk]}
                    stream_resp = StreamResponse(
                        id=stream_id,
                        model=model_name,
                        choices=[StreamChoice(delta=chunk_delta)],
                    )
                    yield f"data: {stream_resp.model_dump_json()}\n\n"

        elif event_type == "message_delta":
            stop_reason = data.get("delta", {}).get("stop_reason")
            finish_reason = _finish_reason_map.get(stop_reason or "", "stop")
            stream_resp = StreamResponse(
                id=stream_id,
                model=model_name,
                choices=[StreamChoice(delta={}, finish_reason=finish_reason)],
            )
            yield f"data: {stream_resp.model_dump_json()}\n\n"

        elif event_type == "error":
            err_msg = data.get("error", {}).get("message", str(data))
            print(f"[native-anthropic SSE error] {err_msg}")

    yield "data: [DONE]\n\n"


@app.post("/v1/chat/completions")
async def chat_completions(
    request: ChatCompletionRequest, client_key: str = Depends(authenticate_client)
):
    """创建聊天完成"""
    model_config = get_model_item(request.model)
    if not model_config:
        raise HTTPException(status_code=404, detail=f"模型 {request.model} 未找到")

    account = await get_next_jetbrains_account()
    auth_token = account["jwt"]
    _input_chars = _request_input_chars(request.messages)

    # --- Native Anthropic passthrough for /v1/chat/completions ---
    # Detect native Anthropic models (including -maxthinking variants)
    _is_maxthinking = request.model.endswith("-maxthinking")
    _jb_profile_raw = request.model[: -len("-maxthinking")] if _is_maxthinking else request.model
    _jb_profile_resolved = resolve_model_alias(_jb_profile_raw)
    _native_id = JB_PROFILE_TO_NATIVE_ANTHROPIC.get(_jb_profile_resolved)

    if _native_id:
        # Build Anthropic-format request body
        _native_messages = []
        _system_parts = []
        for _m in request.messages:
            if _m.role == "system":
                _sys_text = _m.content if isinstance(_m.content, str) else extract_text_content(_m.content)
                if _sys_text:
                    _system_parts.append(_sys_text)
            else:
                _content = _m.content if isinstance(_m.content, (str, list)) else str(_m.content)
                _native_messages.append({"role": _m.role, "content": _content})

        # Anthropic requires non-empty messages; if only system provided, add a placeholder user turn
        if not _native_messages:
            _native_messages.append({"role": "user", "content": " "})

        _native_body: Dict[str, Any] = {
            "model": _native_id,
            "max_tokens": request.max_tokens or 4096,
            "messages": _native_messages,
            "stream": True,
        }
        if _system_parts:
            _native_body["system"] = "\n\n".join(_system_parts)
        if request.temperature is not None:
            _native_body["temperature"] = request.temperature
        if request.top_p is not None:
            _native_body["top_p"] = request.top_p
        if request.stop:
            _native_body["stop_sequences"] = request.stop if isinstance(request.stop, list) else [request.stop]

        # Inject thinking parameters for -maxthinking models
        if _is_maxthinking:
            if _native_id in ANTHROPIC_EXTENDED_THINKING_MODELS:
                _budget = max(1024, (_native_body["max_tokens"]) - 1000)
                _native_body["thinking"] = {"type": "enabled", "budget_tokens": _budget}
            elif _native_id in ANTHROPIC_ADAPTIVE_THINKING_MODELS:
                _native_body["thinking"] = {"type": "adaptive"}
                _native_body["output_config"] = {"effort": "high"}

        _native_headers = {
            "Content-Type": "application/json",
            "grazie-authenticate-jwt": auth_token,
            "grazie-agent": '{"name":"aia:pycharm","version":"251.26094.80.13:251.26094.141"}',
            "User-Agent": "ktor-client",
        }
        print(f"[native-anthropic /v1/chat/completions] profile={_jb_profile_resolved} native_id={_native_id} maxthinking={_is_maxthinking} thinking={_native_body.get('thinking')}")

        async def _native_chat_sse_generator():
            try:
                async with http_client.stream(
                    "POST",
                    "https://api.jetbrains.ai/user/v5/llm/anthropic/v1/messages",
                    json=_native_body,
                    headers=_native_headers,
                ) as _resp:
                    if _resp.status_code == 477:
                        account["has_quota"] = False
                        account["last_quota_check"] = time.time()
                        await _save_accounts_to_file()
                        print(f"Account {account.get('licenseId')} has no quota (477) on native chat path.")
                    if _resp.status_code != 200:
                        _err = await _resp.aread()
                        print(f"[native-anthropic /v1/chat/completions] error {_resp.status_code}: {_err.decode('utf-8', errors='replace')}")
                        return
                    async for _line in _resp.aiter_lines():
                        yield _line
            except Exception as _e:
                print(f"[native-anthropic /v1/chat/completions] exception: {_e}")

        _openai_stream = anthropic_native_sse_to_openai_stream_adapter(
            _native_chat_sse_generator(), request.model
        )
        _tracked = _tracking_stream(_openai_stream, account, _input_chars, client_key, model_name=request.model)

        if request.stream:
            return StreamingResponse(_tracked, media_type="text/event-stream")
        else:
            return await aggregate_stream_for_non_stream_response(_tracked, request.model)

    # 从历史消息中创建 tool_call_id 到 function_name/arguments 的映射
    tool_id_to_func_name_map = {}
    tool_id_to_arguments_map = {}
    for m in request.messages:
        if m.role == "assistant" and m.tool_calls:
            for tc in m.tool_calls:
                if tc.get("id") and tc.get("function", {}).get("name"):
                    tool_id_to_func_name_map[tc["id"]] = tc["function"]["name"]
                    tool_id_to_arguments_map[tc["id"]] = tc["function"].get("arguments", "")

    # 将 OpenAI 格式的消息转换为 JetBrains 格式
    jetbrains_messages = []
    for msg in request.messages:
        text_content = extract_text_content(msg.content)

        if msg.role in ["user", "system"]:
            jetbrains_messages.append(
                {"type": f"{msg.role}_message", "content": text_content}
            )

        elif msg.role == "assistant":
            if msg.tool_calls:
                # 只保留文本内容（如有），functionCall 配对交给 tool 消息处理
                if text_content:
                    jetbrains_messages.append(
                        {"type": "assistant_message", "content": text_content}
                    )
            else:
                if text_content:
                    jetbrains_messages.append(
                        {"type": "assistant_message", "content": text_content}
                    )

        elif msg.role == "tool":
            function_name = _resolve_tool_call_id(msg.tool_call_id or "", tool_id_to_func_name_map)
            if function_name:
                # 每个 tool 消息都独立生成 assistant_message(functionCall) + function_message 配对
                # 避免多工具调用时因顺序不同导致 function_message 前缺少 assistant_message
                jetbrains_messages.append(
                    {
                        "type": "assistant_message",
                        "content": "",
                        "functionCall": {
                            "functionName": function_name,
                            "content": tool_id_to_arguments_map.get(msg.tool_call_id, ""),
                        },
                    }
                )
                jetbrains_messages.append(
                    {
                        "type": "function_message",
                        "content": text_content or " ",
                        "functionName": function_name,
                    }
                )
            else:
                print(
                    f"警告: 无法为 tool_call_id {msg.tool_call_id} 找到对应的函数调用，降级为 user_message"
                )
                if text_content:
                    jetbrains_messages.append({"type": "user_message", "content": f"[Tool result]: {text_content}"})
        else:
            jetbrains_messages.append({"type": "user_message", "content": text_content})

    data = []
    tools = None
    if request.tools:
        data.append({"type": "json", "fqdn": "llm.parameters.functions"})
        tools = [
            {k: v for k, v in t["function"].items() if k in ("name", "description", "parameters")}
            for t in request.tools
        ]
        data.append({"type": "json", "value": json.dumps(tools)})

    is_maxthinking = request.model.endswith("-maxthinking")
    if is_maxthinking:
        resolved_profile = resolve_model_alias(request.model)
        data.append({"type": "int", "fqdn": "llm.parameters.length"})
        data.append({"type": "int", "value": 32000})
        if not resolved_profile.startswith("anthropic-"):
            # reasoning-effort is accepted by Gemini/OpenAI backends
            # Anthropic backend rejects it: "Configuration parameters [reasoningEffort] are not supported for chat Anthropic provider"
            data.append({"type": "text", "fqdn": "llm.parameters.reasoning-effort"})
            data.append({"type": "text", "value": "high"})
        print(f"[maxthinking] /v1/chat/completions profile={resolved_profile} payload data={data}")

    payload = {
        "prompt": "ij.chat.request.new-chat-on-start",
        "profile": resolve_model_alias(request.model),
        "chat": {"messages": jetbrains_messages},
        "parameters": {"data": data},
    }

    headers = {
        "User-Agent": "ktor-client",
        "Accept": "text/event-stream",
        "Content-Type": "application/json",
        "Accept-Charset": "UTF-8",
        "Cache-Control": "no-cache",
        "grazie-agent": '{"name":"aia:pycharm","version":"251.26094.80.13:251.26094.141"}',
        "grazie-authenticate-jwt": auth_token,
    }

    async def api_stream_generator():
        """一个包装 httpx 请求的异步生成器"""
        try:
            async with http_client.stream(
                "POST",
                "https://api.jetbrains.ai/user/v5/llm/chat/stream/v7",
                json=payload,
                headers=headers,
            ) as response:
                if response.status_code == 477:
                    print(f"Account {account.get('licenseId') or 'with static JWT'} has no quota (received 477).")
                    account["has_quota"] = False
                    account["last_quota_check"] = time.time()
                    await _save_accounts_to_file()
                if response.status_code == 400:
                    body = await response.aread()
                    print(f"[/v1/chat/completions] JetBrains 400 error: {body.decode('utf-8', errors='replace')}")
                    print(f"[/v1/chat/completions] payload sent: {json.dumps(payload, ensure_ascii=False)[:3000]}")
                response.raise_for_status()
                async for line in response.aiter_lines():
                    yield line
        except httpx.HTTPStatusError as e:
            if e.response.status_code == 477:
                print(f"Account {account.get('licenseId') or 'with static JWT'} has no quota (received 477).")
                account["has_quota"] = False
                account["last_quota_check"] = time.time()
                await _save_accounts_to_file()
            raise e

    # 创建 OpenAI 格式的流
    openai_sse_stream = openai_stream_adapter(
        api_stream_generator(), request.model, tools or []
    )

    # 返回流式或非流式响应
    if request.stream:
        return StreamingResponse(
            _tracking_stream(openai_sse_stream, account, _input_chars, client_key, model_name=request.model),
            media_type="text/event-stream",
        )
    else:
        tracked = _tracking_stream(openai_sse_stream, account, _input_chars, client_key)
        return await aggregate_stream_for_non_stream_response(tracked, request.model)


def convert_anthropic_to_openai(
    anthropic_req: AnthropicMessageRequest,
) -> ChatCompletionRequest:
    openai_messages = []
    tool_id_to_func_name_map = {}

    if anthropic_req.system:
        system_prompt = ""
        if isinstance(anthropic_req.system, str):
            system_prompt = anthropic_req.system
        elif isinstance(anthropic_req.system, list):
            system_prompt = " ".join(
                [
                    item.get("text", "")
                    for item in anthropic_req.system
                    if isinstance(item, dict) and item.get("type") == "text"
                ]
            )
        if system_prompt:
            openai_messages.append(ChatMessage(role="system", content=system_prompt))

    for msg in anthropic_req.messages:
        if msg.role == "user":
            text_parts = []
            if isinstance(msg.content, str):
                text_parts.append(msg.content)
            else:
                for block in msg.content:
                    if block.type == "text":
                        text_parts.append(block.text)
                    elif block.type == "tool_result" and block.tool_use_id:
                        content_str = (
                            block.content
                            if isinstance(block.content, str)
                            else json.dumps(block.content)
                        )
                        openai_messages.append(
                            ChatMessage(
                                role="tool",
                                tool_call_id=block.tool_use_id,
                                content=content_str,
                            )
                        )

            if text_parts:
                openai_messages.append(
                    ChatMessage(role="user", content=" ".join(text_parts))
                )

        elif msg.role == "assistant":
            text_parts = []
            tool_calls = []
            if isinstance(msg.content, list):
                for block in msg.content:
                    if block.type == "text":
                        text_parts.append(block.text)
                    elif block.type == "tool_use" and block.id and block.name:
                        arguments = (
                            json.dumps(block.input) if block.input is not None else "{}"
                        )
                        tool_calls.append(
                            {
                                "id": block.id,
                                "type": "function",
                                "function": {
                                    "name": block.name,
                                    "arguments": arguments,
                                },
                            }
                        )
                        tool_id_to_func_name_map[block.id] = block.name

            content_text = " ".join(text_parts) if text_parts else None
            openai_messages.append(
                ChatMessage(
                    role="assistant",
                    content=content_text,
                    tool_calls=tool_calls if tool_calls else None,
                )
            )

    openai_tools = None
    if anthropic_req.tools:
        openai_tools = [
            {
                "type": "function",
                "function": {
                    "name": t.name,
                    "description": t.description,
                    "parameters": t.input_schema,
                },
            }
            for t in anthropic_req.tools
        ]

    return ChatCompletionRequest(
        model=anthropic_req.model,
        messages=openai_messages,
        stream=anthropic_req.stream,
        temperature=anthropic_req.temperature,
        max_tokens=anthropic_req.max_tokens,
        top_p=anthropic_req.top_p,
        tools=openai_tools,
        stop=anthropic_req.stop_sequences,
    )


def map_finish_reason(finish_reason: Optional[str]) -> Optional[str]:
    if finish_reason == "stop":
        return "end_turn"
    if finish_reason == "length":
        return "max_tokens"
    if finish_reason == "tool_calls":
        return "tool_use"
    return finish_reason


async def openai_to_anthropic_stream_adapter(
    openai_stream: AsyncGenerator[str, None], model_name: str
) -> AsyncGenerator[str, None]:
    message_id = f"msg_{uuid.uuid4().hex.replace('-', '')}"
    yield f"event: message_start\ndata: {json.dumps({'type': 'message_start', 'message': {'id': message_id, 'type': 'message', 'role': 'assistant', 'model': model_name, 'content': [], 'stop_reason': None, 'stop_sequence': None, 'usage': {'input_tokens': 0, 'output_tokens': 0}}})}\n\n"
    yield f"event: ping\ndata: {json.dumps({'type': 'ping'})}\n\n"

    content_block_index = 0
    text_block_open = False
    tool_blocks = {}  # index -> {id, name, args}

    async for sse_line in openai_stream:
        if not sse_line.startswith("data:") or sse_line.strip() == "data: [DONE]":
            continue

        data_str = sse_line[6:].strip()
        try:
            data = json.loads(data_str)
            if not data.get("choices"):
                continue

            delta = data["choices"][0].get("delta", {})
            finish_reason = data["choices"][0].get("finish_reason")

            if delta.get("content"):
                if not text_block_open:
                    yield f"event: content_block_start\ndata: {json.dumps({'type': 'content_block_start', 'index': content_block_index, 'content_block': {'type': 'text', 'text': ''}})}\n\n"
                    text_block_open = True

                yield f"event: content_block_delta\ndata: {json.dumps({'type': 'content_block_delta', 'index': content_block_index, 'delta': {'type': 'text_delta', 'text': delta['content']}})}\n\n"

            if delta.get("tool_calls"):
                if text_block_open:
                    yield f"event: content_block_stop\ndata: {json.dumps({'type': 'content_block_stop', 'index': content_block_index})}\n\n"
                    text_block_open = False
                    content_block_index += 1

                for tc in delta["tool_calls"]:
                    idx = tc["index"]
                    if idx not in tool_blocks:
                        tool_blocks[idx] = {
                            "id": tc.get("id"),
                            "name": tc.get("function", {}).get("name"),
                            "args": "",
                        }
                        yield f"event: content_block_start\ndata: {json.dumps({'type': 'content_block_start', 'index': content_block_index + idx, 'content_block': {'type': 'tool_use', 'id': tc.get('id'), 'name': tc.get('function', {}).get('name'), 'input': {}}})}\n\n"

                    if tc.get("function", {}).get("arguments"):
                        args_delta = tc["function"]["arguments"]
                        tool_blocks[idx]["args"] += args_delta
                        yield f"event: content_block_delta\ndata: {json.dumps({'type': 'content_block_delta', 'index': content_block_index + idx, 'delta': {'type': 'input_json_delta', 'partial_json': args_delta}})}\n\n"

            if finish_reason:
                if text_block_open:
                    yield f"event: content_block_stop\ndata: {json.dumps({'type': 'content_block_stop', 'index': content_block_index})}\n\n"

                for i in range(len(tool_blocks)):
                    yield f"event: content_block_stop\ndata: {json.dumps({'type': 'content_block_stop', 'index': content_block_index + i})}\n\n"

                message_delta_data = {
                    "type": "message_delta",
                    "delta": {
                        "stop_reason": map_finish_reason(finish_reason),
                        "stop_sequence": None,
                    },
                    "usage": {"input_tokens": 0, "output_tokens": 0},
                }
                yield f"event: message_delta\ndata: {json.dumps(message_delta_data)}\n\n"
                break
        except json.JSONDecodeError:
            print(f"Anthropic adapter JSON decode error: {data_str}")
            continue

    yield f"event: message_stop\ndata: {json.dumps({'type': 'message_stop'})}\n\n"


def convert_openai_to_anthropic_response(
    resp: ChatCompletionResponse,
) -> AnthropicResponseMessage:
    message = resp.choices[0].message
    content_blocks = []

    if message.content:
        content_blocks.append(
            AnthropicResponseContent(type="text", text=message.content)
        )

    if message.tool_calls:
        for tc in message.tool_calls:
            try:
                tool_input = json.loads(tc["function"]["arguments"])
            except json.JSONDecodeError:
                tool_input = {
                    "error": "invalid JSON in arguments",
                    "arguments": tc["function"]["arguments"],
                }
            content_blocks.append(
                AnthropicResponseContent(
                    type="tool_use",
                    id=tc["id"],
                    name=tc["function"]["name"],
                    input=tool_input,
                )
            )

    return AnthropicResponseMessage(
        id=resp.id.replace("chatcmpl-", "msg_"),
        model=resp.model,
        content=content_blocks,
        stop_reason=map_finish_reason(resp.choices[0].finish_reason),
        usage=AnthropicUsage(
            input_tokens=resp.usage.get("prompt_tokens", 0),
            output_tokens=resp.usage.get("completion_tokens", 0),
        ),
    )


@app.post("/v1/messages", response_model=None)
async def messages_completions(
    request: AnthropicMessageRequest, client_key: str = Depends(authenticate_any_client)
):
    """创建符合 Anthropic 规范的聊天完成"""

    # --- Resolve model to JB profile ID ---
    original_model = request.model
    is_maxthinking = original_model.endswith("-maxthinking")
    jb_profile = original_model[: -len("-maxthinking")] if is_maxthinking else original_model

    # Apply anthropic_model_mappings (from models.json)
    if jb_profile in anthropic_model_mappings:
        jb_profile = anthropic_model_mappings[jb_profile]
    jb_profile = resolve_model_alias(jb_profile)

    # --- Native Anthropic passthrough for supported models ---
    native_id = JB_PROFILE_TO_NATIVE_ANTHROPIC.get(jb_profile)
    if native_id:
        account = await get_next_jetbrains_account()
        auth_token = account["jwt"]

        # Build native request body (pass through as-is, only replace model id)
        body: Dict[str, Any] = {
            "model": native_id,
            "max_tokens": request.max_tokens,
            "messages": [m.dict() for m in request.messages],
            "stream": request.stream,
        }
        if request.system:
            body["system"] = request.system
        if request.tools:
            body["tools"] = [t.dict() for t in request.tools]
        if request.temperature is not None:
            body["temperature"] = request.temperature
        if request.top_p is not None:
            body["top_p"] = request.top_p
        if request.stop_sequences:
            body["stop_sequences"] = request.stop_sequences

        # Thinking parameters: client-provided takes priority; maxthinking adds defaults
        if request.thinking:
            body["thinking"] = request.thinking
            if request.output_config:
                body["output_config"] = request.output_config
        elif is_maxthinking:
            if native_id in ANTHROPIC_EXTENDED_THINKING_MODELS:
                budget = max(1024, request.max_tokens - 1000)
                body["thinking"] = {"type": "enabled", "budget_tokens": budget}
            elif native_id in ANTHROPIC_ADAPTIVE_THINKING_MODELS:
                body["thinking"] = {"type": "adaptive"}
                body["output_config"] = {"effort": "high"}

        print(f"[native-anthropic] profile={jb_profile} native_id={native_id} maxthinking={is_maxthinking} thinking={body.get('thinking')}")

        headers = {
            "Content-Type": "application/json",
            "grazie-authenticate-jwt": auth_token,
            "grazie-agent": '{"name":"aia:pycharm","version":"251.26094.80.13:251.26094.141"}',
            "User-Agent": "ktor-client",
        }

        if request.stream:
            async def native_stream_generator():
                async with http_client.stream(
                    "POST",
                    "https://api.jetbrains.ai/user/v5/llm/anthropic/v1/messages",
                    json=body,
                    headers=headers,
                ) as response:
                    if response.status_code != 200:
                        error_body = await response.aread()
                        yield f"event: error\ndata: {error_body.decode('utf-8', errors='replace')}\n\n"
                        return
                    async for line in response.aiter_lines():
                        if line:
                            yield line + "\n"
                        else:
                            yield "\n"

            return StreamingResponse(
                native_stream_generator(),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache", "Connection": "keep-alive"},
            )
        else:
            response = await http_client.post(
                "https://api.jetbrains.ai/user/v5/llm/anthropic/v1/messages",
                json=body,
                headers=headers,
            )
            return Response(
                content=response.content,
                status_code=response.status_code,
                media_type=response.headers.get("content-type", "application/json"),
            )

    # --- Fallback: existing JetBrains chat stream path ---
    openai_request = convert_anthropic_to_openai(request)
    openai_request.model = jb_profile

    # 1. Exact match in anthropic_model_mappings (from models.json config)
    if openai_request.model in anthropic_model_mappings:
        openai_request.model = anthropic_model_mappings[openai_request.model]
        print(f"Model mapping (config): {original_model} -> {openai_request.model}")

    # 2. If still not a known JetBrains model, try smart keyword-based auto-mapping
    if not get_model_item(openai_request.model):
        auto_mapped = smart_map_anthropic_model(original_model)
        if auto_mapped:
            print(f"Model mapping (auto): {original_model} -> {auto_mapped}")
            openai_request.model = auto_mapped

    model_config = get_model_item(openai_request.model)
    if not model_config:
        raise HTTPException(
            status_code=404, detail=f"模型 {original_model} 未找到，且无法自动映射到可用的 JetBrains 模型"
        )

    account = await get_next_jetbrains_account()
    auth_token = account["jwt"]
    _input_chars = _request_input_chars(openai_request.messages)

    tool_id_to_func_name_map = {}
    tool_id_to_arguments_map = {}
    covered_tool_ids = set()
    for m in openai_request.messages:
        if m.role == "assistant" and m.tool_calls:
            for tc in m.tool_calls:
                if tc.get("id") and tc.get("function", {}).get("name"):
                    tool_id_to_func_name_map[tc["id"]] = tc["function"]["name"]
                    tool_id_to_arguments_map[tc["id"]] = tc["function"].get("arguments", "")

    jetbrains_messages = []
    for msg in openai_request.messages:
        text_content = extract_text_content(msg.content) or ""
        if msg.role in ["user", "system"]:
            jetbrains_messages.append(
                {"type": f"{msg.role}_message", "content": text_content or " "}
            )
        elif msg.role == "assistant":
            if msg.tool_calls:
                first_tool_call = msg.tool_calls[0]
                tool_id_to_func_name_map[first_tool_call["id"]] = first_tool_call["function"]["name"]
                tool_id_to_arguments_map[first_tool_call["id"]] = first_tool_call["function"].get("arguments", "")
                covered_tool_ids.add(first_tool_call["id"])
                jetbrains_messages.append(
                    {
                        "type": "assistant_message",
                        "content": text_content,
                        "functionCall": {
                            "functionName": first_tool_call["function"]["name"],
                            "content": first_tool_call["function"]["arguments"],
                        },
                    }
                )
            else:
                if text_content:
                    jetbrains_messages.append(
                        {"type": "assistant_message", "content": text_content}
                    )
        elif msg.role == "tool":
            function_name = _resolve_tool_call_id(msg.tool_call_id or "", tool_id_to_func_name_map)
            if function_name:
                if msg.tool_call_id and msg.tool_call_id not in covered_tool_ids:
                    jetbrains_messages.append(
                        {
                            "type": "assistant_message",
                            "content": "",
                            "functionCall": {
                                "functionName": function_name,
                                "content": tool_id_to_arguments_map.get(msg.tool_call_id, ""),
                            },
                        }
                    )
                    covered_tool_ids.add(msg.tool_call_id)
                jetbrains_messages.append(
                    {
                        "type": "function_message",
                        "content": text_content or " ",
                        "functionName": function_name,
                    }
                )
            else:
                print(
                    f"警告: 无法为 tool_call_id {msg.tool_call_id} 找到对应的函数调用，降级为 user_message"
                )
                if text_content:
                    jetbrains_messages.append({"type": "user_message", "content": f"[Tool result]: {text_content}"})

    data = []
    tools = None
    if openai_request.tools:
        data.append({"type": "json", "fqdn": "llm.parameters.functions"})
        tools = [
            {k: v for k, v in t["function"].items() if k in ("name", "description", "parameters")}
            for t in openai_request.tools
        ]
        data.append({"type": "json", "value": json.dumps(tools)})

    is_maxthinking = openai_request.model.endswith("-maxthinking")
    if is_maxthinking:
        resolved_profile = resolve_model_alias(openai_request.model)
        data.append({"type": "int", "fqdn": "llm.parameters.length"})
        data.append({"type": "int", "value": 32000})
        if not resolved_profile.startswith("anthropic-"):
            # reasoning-effort is accepted by Gemini/OpenAI backends
            # Anthropic backend rejects it: "Configuration parameters [reasoningEffort] are not supported for chat Anthropic provider"
            data.append({"type": "text", "fqdn": "llm.parameters.reasoning-effort"})
            data.append({"type": "text", "value": "high"})
        print(f"[maxthinking] /v1/messages profile={resolved_profile} payload data={data}")

    payload = {
        "prompt": "ij.chat.request.new-chat-on-start",
        "profile": resolve_model_alias(openai_request.model),
        "chat": {"messages": jetbrains_messages},
        "parameters": {"data": data},
    }
    headers = {
        "User-Agent": "ktor-client",
        "Accept": "text/event-stream",
        "Content-Type": "application/json",
        "Accept-Charset": "UTF-8",
        "Cache-Control": "no-cache",
        "grazie-agent": '{"name":"aia:pycharm","version":"251.26094.80.13:251.26094.141"}',
        "grazie-authenticate-jwt": auth_token,
    }

    print(f"[/v1/messages] profile={openai_request.model} msgs={len(jetbrains_messages)} types={[m['type'] for m in jetbrains_messages]}")

    async def api_stream_generator():
        try:
            async with http_client.stream(
                "POST",
                "https://api.jetbrains.ai/user/v5/llm/chat/stream/v7",
                json=payload,
                headers=headers,
            ) as response:
                if response.status_code == 477:
                    print(f"Account {account.get('licenseId') or 'with static JWT'} has no quota (received 477).")
                    account["has_quota"] = False
                    account["last_quota_check"] = time.time()
                    await _save_accounts_to_file()
                if response.status_code == 400:
                    body = await response.aread()
                    print(f"[/v1/messages] JetBrains 400 error body: {body.decode('utf-8', errors='replace')}")
                    print(f"[/v1/messages] payload sent: {json.dumps(payload, ensure_ascii=False)[:2000]}")
                response.raise_for_status()
                async for line in response.aiter_lines():
                    yield line
        except httpx.HTTPStatusError as e:
            if e.response.status_code == 477:
                print(f"Account {account.get('licenseId') or 'with static JWT'} has no quota (received 477).")
                account["has_quota"] = False
                account["last_quota_check"] = time.time()
                await _save_accounts_to_file()
            raise e

    openai_sse_stream = openai_stream_adapter(
        api_stream_generator(), openai_request.model, tools or []
    )
    tracked_stream = _tracking_stream(openai_sse_stream, account, _input_chars, client_key, model_name=openai_request.model)

    if openai_request.stream:
        anthropic_stream = openai_to_anthropic_stream_adapter(
            tracked_stream, openai_request.model
        )
        return StreamingResponse(anthropic_stream, media_type="text/event-stream")
    else:
        openai_response = await aggregate_stream_for_non_stream_response(
            tracked_stream, openai_request.model
        )
        return convert_openai_to_anthropic_response(openai_response)


# 主程序入口
if __name__ == "__main__":
    import os

    # 创建示例配置文件（如果不存在）
    if not os.path.exists("client_api_keys.json"):
        with open("client_api_keys.json", "w", encoding="utf-8") as f:
            json.dump(["sk-your-custom-key-here"], f, indent=2)
        print("已创建示例 client_api_keys.json 文件")

    if not os.path.exists("accounts.json"):
        with open("accounts.json", "w", encoding="utf-8") as f:
            json.dump([{"jwt": "your-jwt-here"}], f, indent=2)
        print("已创建示例 accounts.json 文件")

    if not os.path.exists("models.json"):
        with open("models.json", "w", encoding="utf-8") as f:
            example_config = {
                "models": ["anthropic-claude-3.5-sonnet"],
                "anthropic_model_mappings": {
                    "claude-3.5-sonnet": "anthropic-claude-3.5-sonnet",
                    "sonnet": "anthropic-claude-3.5-sonnet"
                }
            }
            json.dump(example_config, f, indent=2)
        print("已创建示例 models.json 文件")

    print("正在启动 JetBrains AI OpenAI Compatible API 服务器...")
    print("端点:")
    print("  GET  /v1/models")
    print("  POST /v1/chat/completions")
    print("  POST /v1/messages")
    print("\n在 Authorization header 中使用客户端 API 密钥 (Bearer sk-xxx)")

    uvicorn.run(app, host="0.0.0.0", port=8000)
