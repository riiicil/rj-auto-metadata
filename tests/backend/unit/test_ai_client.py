"""Unit tests for Sub-Phase 2.1: universal OpenAI-compat vision client, 4-tier filter, and key rotator."""

from __future__ import annotations

import asyncio
import json
from datetime import date
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.core.ai_client import (
    ApiKeyRotator,
    AsyncAiClient,
    build_provider_headers,
    build_vision_messages,
    fetch_provider_models,
    get_model_request_profile,
    parse_api_keys,
    parse_model_list,
    resolve_chat_endpoint,
    resolve_models_endpoint,
    verify_provider_api_keys,
)
from app.core.errors import AiClientError, is_fatal_ai_error, is_retryable_ai_error
from app.core.provider_presets import (
    PROVIDER_PRESETS,
    get_provider_preset,
    list_provider_presets,
    resolve_provider_base_url,
)
from app.db.database import init_db, reset_engine
from app.services import provider_service


def _make_sample_image(path: Path, fmt: str = "JPEG") -> Path:
    img = Image.new("RGB", (16, 16), color=(12, 140, 130))
    img.save(path, format=fmt)
    return path


def _chat_ok_response(content: str, *, model: str = "vision-model") -> dict[str, Any]:
    return {
        "id": "chatcmpl-test",
        "model": model,
        "choices": [
            {
                "index": 0,
                "finish_reason": "stop",
                "message": {"role": "assistant", "content": content},
            }
        ],
        "usage": {"prompt_tokens": 10, "completion_tokens": 20},
    }


def test_provider_presets_zero_fallback_models_and_strict_resolution() -> None:
    presets = list_provider_presets()
    names = [p["name"] for p in presets]
    assert names == [
        "Gemini",
        "OpenAI",
        "OpenRouter",
        "KoboiLLM",
        "Aivene",
        "Custom",
    ]
    assert len(PROVIDER_PRESETS) == 6
    for preset in presets:
        assert "default_model" not in preset
        assert "models" not in preset

    assert get_provider_preset("gemini").base_url.endswith("/v1beta/openai/")
    assert resolve_provider_base_url("OpenAI") == "https://api.openai.com/v1"
    assert resolve_provider_base_url("KoboiLLM") == "https://api.koboillm.com/v1"
    assert resolve_provider_base_url("Aivene") == "https://api.aivene.com/v1"
    assert get_provider_preset("aivene").name == "Aivene"
    assert resolve_provider_base_url("Custom", "https://my.proxy/v1") == "https://my.proxy/v1"

    for removed in ("Groq", "Mistral", "Blackbox", "iLabs", "NonExistentProvider"):
        with pytest.raises(AiClientError) as exc_unknown:
            get_provider_preset(removed)
        assert exc_unknown.value.code == "PROVIDER_NOT_CONFIGURED"
        assert is_fatal_ai_error(exc_unknown.value.code) is True

    with pytest.raises(AiClientError) as exc_custom:
        resolve_provider_base_url("Custom", "")
    assert exc_custom.value.code == "CUSTOM_BASE_URL_REQUIRED"


def test_endpoint_resolution_ssrf_and_provider_headers() -> None:
    assert (
        resolve_chat_endpoint("https://proxy.example.com/v1?api=1#frag")
        == "https://proxy.example.com/v1/chat/completions?api=1#frag"
    )
    assert (
        resolve_chat_endpoint("https://proxy.example.com/v1/chat/completions/?k=2")
        == "https://proxy.example.com/v1/chat/completions?k=2"
    )
    assert (
        resolve_chat_endpoint("https://proxy.example.com/chat/completions/v1")
        == "https://proxy.example.com/chat/completions/v1/chat/completions"
    )
    assert (
        resolve_models_endpoint("https://proxy.example.com/v1/chat/completions?x=9")
        == "https://proxy.example.com/v1/models?x=9"
    )
    assert (
        resolve_models_endpoint("http://127.0.0.1:11434/v1")
        == "http://127.0.0.1:11434/v1/models"
    )

    with pytest.raises(AiClientError) as exc_ssrf:
        resolve_chat_endpoint("http://169.254.169.254/latest/meta-data/")
    assert exc_ssrf.value.code == "SSRF_BLOCKED"

    gem_hdrs = build_provider_headers(
        provider_name="Gemini",
        base_url="https://generativelanguage.googleapis.com/v1beta/openai/",
        active_key="gem-key-123",
    )
    assert gem_hdrs["Authorization"] == "Bearer gem-key-123"
    assert gem_hdrs["x-goog-api-key"] == "gem-key-123"
    assert "HTTP-Referer" not in gem_hdrs

    or_hdrs = build_provider_headers(
        provider_name="OpenRouter",
        base_url="https://openrouter.ai/api/v1",
        active_key="or-key-123",
    )
    assert or_hdrs["HTTP-Referer"] == "https://github.com/riiicil/rj-auto-metadata"
    assert or_hdrs["X-Title"] == "RJ Auto Metadata"

    custom_or_hdrs = build_provider_headers(
        provider_name="Custom",
        base_url="https://openrouter.ai/api/v1",
        active_key="custom-key-123",
    )
    assert "HTTP-Referer" not in custom_or_hdrs
    assert "X-Title" not in custom_or_hdrs


@pytest.mark.asyncio
async def test_client_requires_selected_model_and_builds_multiframe_video_payload(
    tmp_path: Path,
) -> None:
    no_model_client = AsyncAiClient(provider="OpenAI", model="", api_keys=["sk-valid-key-1"])
    with pytest.raises(AiClientError) as exc_model:
        await no_model_client.chat_completion(
            messages=[{"role": "user", "content": "hi"}],
        )
    assert exc_model.value.code == "MODEL_SELECTION_REQUIRED"

    frame1 = _make_sample_image(tmp_path / "frame1.jpg", "JPEG")
    frame2 = _make_sample_image(tmp_path / "frame2.png", "PNG")
    frame3 = _make_sample_image(tmp_path / "frame3.jpg", "JPEG")

    messages = build_vision_messages(
        "System prompt",
        "Analyze 3 video frames",
        images=[frame1, frame2, frame3],
        image_detail="low",
    )
    user_parts = messages[1]["content"]
    assert user_parts[0] == {"type": "text", "text": "Analyze 3 video frames"}
    assert len(user_parts) == 4
    assert user_parts[1]["image_url"]["url"].startswith("data:image/jpeg;base64,")
    assert user_parts[2]["image_url"]["url"].startswith("data:image/png;base64,")
    assert user_parts[3]["image_url"]["url"].startswith("data:image/jpeg;base64,")
    assert user_parts[1]["image_url"]["detail"] == "low"

    captured_payloads: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_payloads.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(
            200,
            json=_chat_ok_response('{"title": "Sunset hills."}'),
            request=request,
        )

    client = AsyncAiClient(
        provider="Gemini",
        model="models/gemini-2.5-flash",
        api_keys=["AIza-test-key"],
        transport=httpx.MockTransport(handler),
    )
    result = await client.chat_completion(messages=messages)
    assert result["raw_content"] == '{"title": "Sunset hills."}'
    assert result["model"] == "gemini-2.5-flash"
    assert len(captured_payloads[0]["messages"][1]["content"]) == 4

    # Local LLM URL allows empty API keys
    local_client = AsyncAiClient(
        provider="Custom",
        base_url="http://127.0.0.1:11434/v1",
        model="local-llava",
        api_keys=[],
        transport=httpx.MockTransport(handler),
    )
    local_res = await local_client.chat_completion(messages=messages)
    assert local_res["raw_content"] == '{"title": "Sunset hills."}'


@pytest.mark.asyncio
async def test_http_400_parameter_self_healing_retries_cleanly() -> None:
    calls: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        calls.append(body)
        if len(calls) == 1:
            return httpx.Response(
                400,
                json={
                    "error": {
                        "message": "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead. Also 'temperature' and 'response_format' and 'reasoning_effort' are not supported."
                    }
                },
                request=request,
            )
        if len(calls) == 2:
            return httpx.Response(
                400,
                json={"error": {"message": "max_completion_tokens exceeds maximum of 2048"}},
                request=request,
            )
        return httpx.Response(200, json=_chat_ok_response('{"ok": true}'), request=request)

    client = AsyncAiClient(
        provider="OpenAI",
        model="custom-vision-model",
        api_keys=["sk-test-selfheal"],
        max_retries=4,
        transport=httpx.MockTransport(handler),
    )
    res = await client.chat_completion(
        messages=[{"role": "user", "content": "describe"}],
        temperature=0.4,
        max_tokens=8192,
        response_format={"type": "json_object"},
        reasoning_effort="low",
    )
    assert res["raw_content"] == '{"ok": true}'
    assert len(calls) == 3
    assert "temperature" not in calls[-1]
    assert "response_format" not in calls[-1]
    assert "reasoning_effort" not in calls[-1]
    assert "max_tokens" not in calls[-1]
    assert calls[-1]["max_completion_tokens"] == 2048
    assert any("Swapped max_tokens" in note for note in res["adaptations"])
    assert any("Clamped max_completion_tokens" in note for note in res["adaptations"])

    # Also strip response_format when provider complains about json_object / json mode
    rf_calls: list[dict[str, Any]] = []

    def json_mode_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        rf_calls.append(body)
        if len(rf_calls) == 1:
            return httpx.Response(
                400,
                json={"error": {"message": "json_object is not supported by this model"}},
                request=request,
            )
        return httpx.Response(200, json=_chat_ok_response('{"ok": true}'), request=request)

    rf_client = AsyncAiClient(
        provider="OpenRouter",
        model="vision-model",
        api_keys=["sk-test-json-mode"],
        max_retries=2,
        transport=httpx.MockTransport(json_mode_handler),
    )
    rf_res = await rf_client.chat_completion(
        messages=[{"role": "user", "content": "describe"}],
        response_format={"type": "json_object"},
    )
    assert rf_res["raw_content"] == '{"ok": true}'
    assert "response_format" in rf_calls[0]
    assert "response_format" not in rf_calls[1]


@pytest.mark.asyncio
async def test_rate_limit_rotates_keys_with_retry_after_and_sleeps_when_all_cooled() -> None:
    now = [100.0]
    rotator = ApiKeyRotator(["short", "key-two-999"], clock=lambda: now[0])
    assert rotator.keys == ["short", "key-two-999"]

    idx, key, wait = rotator.select_key(0)
    assert (idx, key, wait) == (0, "short", 0.0)
    rotator.mark_cooldown("short", 12.0)
    assert rotator.is_in_cooldown("short") is True

    idx2, key2, wait2 = rotator.select_key()
    assert (idx2, key2, wait2) == (1, "key-two-999", 0.0)
    rotator.mark_cooldown("key-two-999", 5.0)
    _idx3, key3, wait3 = rotator.select_key()
    assert key3 == "key-two-999"
    assert 4.9 <= wait3 <= 5.1

    seen_auth_headers: list[str] = []
    sleeps: list[float] = []
    retry_logs: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_auth_headers.append(request.headers.get("authorization", ""))
        if len(seen_auth_headers) == 1:
            return httpx.Response(
                429,
                headers={"Retry-After": "10"},
                json={"error": {"message": "Rate limit key 1"}},
                request=request,
            )
        if len(seen_auth_headers) == 2:
            return httpx.Response(
                429,
                headers={"Retry-After": "4"},
                json={"error": {"message": "Rate limit key 2"}},
                request=request,
            )
        return httpx.Response(200, json=_chat_ok_response('{"ok": "rotated"}'), request=request)

    async def fake_sleep(delay: float, _cancel: asyncio.Event | None) -> None:
        sleeps.append(delay)
        now[0] += delay

    client = AsyncAiClient(
        provider="KoboiLLM",
        model="vision-model",
        api_keys=["key-one", "key-two"],
        base_delay=0.5,
        max_retries=4,
        transport=httpx.MockTransport(handler),
        sleep_fn=fake_sleep,
        on_retry=retry_logs.append,
        clock=lambda: now[0],
    )
    res = await client.chat_completion(
        messages=[{"role": "user", "content": "describe"}],
        request_index=0,
    )
    assert res["raw_content"] == '{"ok": "rotated"}'
    assert seen_auth_headers == ["Bearer key-one", "Bearer key-two", "Bearer key-two"]
    # First 429 rotated immediately to healthy key-two with 0 sleep; second 429 waited >= 4s
    assert len(sleeps) == 1
    assert sleeps[0] >= 4.0
    assert any("rotating immediately" in msg for msg in retry_logs)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status_code", "expected_code"),
    [
        (401, "API_KEY_INVALID"),
        (402, "PAYMENT_REQUIRED"),
        (403, "API_KEY_INVALID"),
        (404, "MODEL_NOT_FOUND"),
    ],
)
async def test_fast_fail_on_401_402_403_404_zero_retries(
    status_code: int,
    expected_code: str,
) -> None:
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        return httpx.Response(status_code, json={"error": {"message": "fail"}}, request=request)

    client = AsyncAiClient(
        provider="Aivene",
        model="vision-large-latest",
        api_keys=["k1", "k2"],
        max_retries=4,
        transport=httpx.MockTransport(handler),
    )
    with pytest.raises(AiClientError) as exc:
        await client.chat_completion(messages=[{"role": "user", "content": "hi"}])
    assert exc.value.code == expected_code
    assert exc.value.status == status_code
    # 404 is model-level (1 attempt even with 2 keys); 401/402/403 try each key once (2 attempts) with 0 retries per key.
    assert attempts == (1 if status_code == 404 else 2)

    # Single-key 401/402/403/404 always fast-fails in 1 attempt
    single_attempts = 0

    def single_handler(request: httpx.Request) -> httpx.Response:
        nonlocal single_attempts
        single_attempts += 1
        return httpx.Response(status_code, json={"error": {"message": "fail"}}, request=request)

    single_client = AsyncAiClient(
        provider="Aivene",
        model="vision-large-latest",
        api_keys=["k1"],
        max_retries=4,
        transport=httpx.MockTransport(single_handler),
    )
    with pytest.raises(AiClientError) as exc_single:
        await single_client.chat_completion(messages=[{"role": "user", "content": "hi"}])
    assert exc_single.value.code == expected_code
    assert single_attempts == 1
    assert is_fatal_ai_error(expected_code) is True
    assert is_retryable_ai_error(expected_code) is False


@pytest.mark.asyncio
async def test_cancel_event_and_redirect_ssrf_guard() -> None:
    cancel = asyncio.Event()
    cancel.set()

    client = AsyncAiClient(
        provider="OpenAI",
        model="gpt-5-mini",
        api_keys=["sk-test"],
        transport=httpx.MockTransport(
            lambda req: httpx.Response(200, json=_chat_ok_response("{}"), request=req)
        ),
    )
    with pytest.raises(AiClientError) as exc_abort:
        await client.chat_completion(
            messages=[{"role": "user", "content": "hi"}],
            cancel_event=cancel,
        )
    assert exc_abort.value.code == "ABORTED"

    # Redirect to metadata endpoint blocked
    redirect_client = AsyncAiClient(
        provider="Custom",
        base_url="https://api.example.com/v1",
        model="vision-1",
        api_keys=["sk-test"],
        transport=httpx.MockTransport(
            lambda req: httpx.Response(
                302,
                headers={"Location": "http://169.254.169.254/latest"},
                request=req,
            )
        ),
    )
    with pytest.raises(AiClientError) as exc_ssrf:
        await redirect_client.chat_completion(messages=[{"role": "user", "content": "hi"}])
    assert exc_ssrf.value.code == "SSRF_BLOCKED"

    # Cross-origin public redirect strips auth headers; same-origin preserves them
    seen_redirect_auth: list[tuple[str, str, str]] = []

    def auth_redirect_handler(request: httpx.Request) -> httpx.Response:
        seen_redirect_auth.append(
            (
                str(request.url),
                request.headers.get("authorization", ""),
                request.headers.get("x-goog-api-key", ""),
            )
        )
        if str(request.url) == "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions":
            return httpx.Response(
                307,
                headers={"Location": "https://generativelanguage.googleapis.com/v2/chat/completions"},
                request=request,
            )
        if str(request.url) == "https://generativelanguage.googleapis.com/v2/chat/completions":
            return httpx.Response(
                307,
                headers={"Location": "https://cdn.other-host.example/v2/chat/completions"},
                request=request,
            )
        return httpx.Response(200, json=_chat_ok_response('{"ok": true}'), request=request)

    redir_auth_client = AsyncAiClient(
        provider="Gemini",
        model="gemini-2.5-flash",
        api_keys=["AIza-secret-redirect-key"],
        transport=httpx.MockTransport(auth_redirect_handler),
    )
    redir_res = await redir_auth_client.chat_completion(messages=[{"role": "user", "content": "hi"}])
    assert redir_res["raw_content"] == '{"ok": true}'
    assert seen_redirect_auth[0][1] == "Bearer AIza-secret-redirect-key"
    assert seen_redirect_auth[1][1] == "Bearer AIza-secret-redirect-key"
    assert seen_redirect_auth[1][2] == "AIza-secret-redirect-key"
    assert seen_redirect_auth[2][1] == ""
    assert seen_redirect_auth[2][2] == ""


def test_parse_model_list_4_tier_vision_filter() -> None:
    # Tier 1 + Tier 2B (Mistral capabilities) + Tier 2C (OpenRouter arch) + Tier 2D (Gemini native) + Tier 3
    openai_payload = {
        "data": [
            {"id": "text-embedding-3-large"},
            {"id": "whisper-1"},
            {"id": "dall-e-3"},
            {"id": "gpt-5.4-mini"},
            {"id": "pixtral-12b", "capabilities": {"vision": True, "completion_chat": True}},
            {"id": "mistral-text-only", "capabilities": {"vision": False, "completion_chat": True}},
            {"id": "inactive-vision-model", "active": False},
            {
                "id": "openrouter-multimodal",
                "architecture": {"input_modalities": ["text", "image"]},
            },
            {
                "id": "openrouter-text-only",
                "architecture": {"input_modalities": ["text"]},
            },
        ]
    }
    parsed = parse_model_list(openai_payload)
    assert "gpt-5.4-mini" in parsed["recommended_models"]
    assert "pixtral-12b" in parsed["recommended_models"]
    assert "openrouter-multimodal" in parsed["recommended_models"]
    assert "text-embedding-3-large" not in parsed["recommended_models"]
    assert "whisper-1" not in parsed["recommended_models"]
    assert "mistral-text-only" not in parsed["recommended_models"]
    assert "inactive-vision-model" not in parsed["recommended_models"]
    assert "openrouter-text-only" not in parsed["recommended_models"]
    assert len(parsed["models"]) == 9

    # Tier 2D: Gemini native format
    gemini_payload = {
        "models": [
            {
                "name": "models/gemini-2.5-flash-lite",
                "supportedGenerationMethods": ["generateContent"],
                "inputTokenLimit": 1000000,
                "outputTokenLimit": 8192,
            },
            {
                "name": "models/embedding-001",
                "supportedGenerationMethods": ["embedContent"],
            },
        ]
    }
    parsed_gem = parse_model_list(gemini_payload)
    assert parsed_gem["recommended_models"] == ["gemini-2.5-flash-lite"]
    assert parsed_gem["model_limits"]["gemini-2.5-flash-lite"] == {
        "context_window": 1000000,
        "max_output_tokens": 8192,
    }

    # Tier 4: Fail-open guard for custom non-standard naming
    custom_payload = {"data": [{"id": "company-internal-v1"}, {"id": "text-embed-v1"}]}
    parsed_custom = parse_model_list(custom_payload)
    assert parsed_custom["recommended_models"] == ["company-internal-v1"]

    assert parse_api_keys("key1, key2\n'key3'\nkey1") == ["key1", "key2", "key3"]


@pytest.mark.asyncio
async def test_fetch_models_and_verify_keys_async() -> None:
    def models_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "data": [
                    {"id": "gpt-5.4-mini"},
                    {"id": "text-embedding-3-small"},
                ]
            },
            request=request,
        )

    fetched_filtered = await fetch_provider_models(
        provider="OpenAI",
        api_keys=["sk-valid"],
        show_all=False,
        transport=httpx.MockTransport(models_handler),
    )
    assert fetched_filtered["displayed_models"] == ["gpt-5.4-mini"]
    assert fetched_filtered["total_count"] == 2
    assert fetched_filtered["recommended_count"] == 1

    fetched_all = await fetch_provider_models(
        provider="OpenAI",
        api_keys=["sk-valid"],
        show_all=True,
        transport=httpx.MockTransport(models_handler),
    )
    assert set(fetched_all["displayed_models"]) == {"gpt-5.4-mini", "text-embedding-3-small"}

    # Key verification: 200 valid, 401 invalid, 402 payment, 404 /models -> chat fallback 200
    def verify_handler(request: httpx.Request) -> httpx.Response:
        auth = request.headers.get("authorization", "")
        if auth == "Bearer k-valid-0001":
            return httpx.Response(200, json={"data": []}, request=request)
        if auth == "Bearer k-bad-0002":
            return httpx.Response(401, json={"error": {"message": "bad key"}}, request=request)
        if auth == "Bearer k-pay-0003":
            return httpx.Response(402, json={"error": {"message": "no balance"}}, request=request)
        if auth == "Bearer k-fallback-0004":
            if request.url.path.endswith("/models"):
                return httpx.Response(404, json={"error": {"message": "no models"}}, request=request)
            return httpx.Response(200, json=_chat_ok_response("pong"), request=request)
        return httpx.Response(500, request=request)

    results = await verify_provider_api_keys(
        provider="Aivene",
        api_keys=["k-valid-0001", "k-bad-0002", "k-pay-0003", "k-fallback-0004"],
        model="vision-12b",
        transport=httpx.MockTransport(verify_handler),
    )
    assert [r["valid"] for r in results] == [True, False, False, True]
    assert [r["status_code"] for r in results] == [
        "OK",
        "API_KEY_INVALID",
        "PAYMENT_REQUIRED",
        "OK",
    ]
    assert [r["http_status"] for r in results] == [200, 401, 402, 200]
    for raw_secret in ("k-valid-0001", "k-bad-0002", "k-pay-0003", "k-fallback-0004"):
        assert raw_secret not in json.dumps(results)


def test_providers_api_endpoints_auth_saved_keys_and_ssrf(
    client: TestClient,
    unauth_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    data_dir = tmp_path / "rjam_providers_db"
    monkeypatch.setenv("RJ_APP_DATA_DIR", str(data_dir))
    monkeypatch.setenv("RJ_LOGS_DIR", str(data_dir / "logs"))
    monkeypatch.setenv("RJ_SAFE_STORAGE_KEY", "provider-api-test-secret")
    reset_engine()
    init_db()

    try:
        assert unauth_client.get("/api/providers").status_code == 401
        assert (
            unauth_client.post("/api/providers/models", json={"provider": "OpenAI"}).status_code
            == 401
        )
        assert (
            unauth_client.post(
                "/api/providers/verify-keys", json={"provider": "OpenAI"}
            ).status_code
            == 401
        )

        # Save an encrypted key in settings
        save_resp = client.put(
            "/api/settings",
            json={
                "provider": "OpenRouter",
                "api_keys_by_provider": {"OpenRouter": ["sk-or-v1-secretkey9876"]},
                "selected_model_by_provider": {"OpenRouter": "qwen/qwen2.5-vl"},
            },
        )
        assert save_resp.status_code == 200

        providers_resp = client.get("/api/providers")
        assert providers_resp.status_code == 200
        by_name = {p["name"]: p for p in providers_resp.json()["providers"]}
        assert len(by_name) == 6
        assert by_name["KoboiLLM"]["base_url"] == "https://api.koboillm.com/v1"
        assert by_name["Aivene"]["base_url"] == "https://api.aivene.com/v1"
        assert by_name["OpenRouter"]["has_saved_keys"] is True
        assert by_name["OpenRouter"]["saved_key_count"] == 1
        assert by_name["OpenRouter"]["selected_model"] == "qwen/qwen2.5-vl"

        # SSRF on Custom endpoint returns HTTP 400
        ssrf_resp = client.post(
            "/api/providers/models",
            json={"provider": "Custom", "base_url": "http://169.254.169.254/v1"},
        )
        assert ssrf_resp.status_code == 400

        # Mocked transport via provider_service.fetch_provider_models / verify_provider_api_keys
        async def fake_fetch_models(**kwargs):
            assert kwargs["api_keys"] == ["sk-or-v1-secretkey9876"]
            return {
                "models": ["qwen/qwen2.5-vl", "text-embedding-ada-002"],
                "recommended_models": ["qwen/qwen2.5-vl"],
                "displayed_models": (
                    ["qwen/qwen2.5-vl", "text-embedding-ada-002"]
                    if kwargs["show_all"]
                    else ["qwen/qwen2.5-vl"]
                ),
                "total_count": 2,
                "recommended_count": 1,
                "model_limits": {},
            }

        async def fake_verify_keys(**kwargs):
            assert kwargs["api_keys"] == ["sk-or-v1-secretkey9876"]
            return [
                {
                    "index": 0,
                    "masked_key": "sk-o...9876",
                    "valid": True,
                    "http_status": 200,
                    "status_code": "OK",
                    "message": "API key is valid.",
                }
            ]

        monkeypatch.setattr(provider_service, "fetch_provider_models", fake_fetch_models)
        monkeypatch.setattr(provider_service, "verify_provider_api_keys", fake_verify_keys)

        models_resp = client.post(
            "/api/providers/models",
            json={"provider": "OpenRouter", "show_all": False},
        )
        assert models_resp.status_code == 200
        assert models_resp.json()["displayed_models"] == ["qwen/qwen2.5-vl"]

        verify_resp = client.post(
            "/api/providers/verify-keys",
            json={"provider": "OpenRouter", "api_keys": ["sk-o...9876"]},
        )
        assert verify_resp.status_code == 200
        assert verify_resp.json()["valid_count"] == 1
        assert "sk-or-v1-secretkey9876" not in verify_resp.text

        # Bullet placeholders sent to /api/providers/models are rejected cleanly (400 API_KEY_INVALID)
        bullet_models_resp = client.post(
            "/api/providers/models",
            json={"provider": "OpenRouter", "api_keys": ["\u2022" * 22], "show_all": False},
        )
        assert bullet_models_resp.status_code == 400
        assert bullet_models_resp.headers.get("X-Error-Code") == "API_KEY_INVALID"

        # Canonical masked preview resolves back to stored ASCII key safely
        masked_models_resp = client.post(
            "/api/providers/models",
            json={"provider": "OpenRouter", "api_keys": ["sk-o...9876"], "show_all": False},
        )
        assert masked_models_resp.status_code == 200
    finally:
        reset_engine()


@pytest.mark.asyncio
async def test_multi_key_dead_key_failover_expanded_http_errors_and_non_ascii_key_guard() -> None:
    from app.core.security import unmask_preserved_secrets

    # 1. Multi-key dead-key retirement: key-1 returns 402 -> retired, fails over to key-2 (200),
    # and subsequent requests skip key-1 without hitting it again.
    seen_auths: list[str] = []
    failover_logs: list[str] = []

    def failover_handler(request: httpx.Request) -> httpx.Response:
        auth = request.headers.get("authorization", "")
        seen_auths.append(auth)
        if auth == "Bearer sk-empty-balance-1":
            return httpx.Response(402, json={"error": {"message": "no credits"}}, request=request)
        if auth == "Bearer sk-invalid-2":
            return httpx.Response(401, json={"error": {"message": "bad key"}}, request=request)
        if auth == "Bearer sk-healthy-3":
            return httpx.Response(200, json=_chat_ok_response('{"title":"ok"}'), request=request)
        return httpx.Response(500, request=request)

    client = AsyncAiClient(
        provider="OpenAI",
        model="gpt-5-mini",
        api_keys=["sk-empty-balance-1", "sk-invalid-2", "sk-healthy-3"],
        transport=httpx.MockTransport(failover_handler),
        on_retry=failover_logs.append,
    )
    res1 = await client.chat_completion(
        messages=[{"role": "user", "content": "hi"}],
        request_index=0,
    )
    assert res1["used_key_index"] == 2
    assert seen_auths == [
        "Bearer sk-empty-balance-1",
        "Bearer sk-invalid-2",
        "Bearer sk-healthy-3",
    ]
    assert len(failover_logs) == 2
    assert client.rotator.alive_key_count() == 1

    # Second call goes straight to healthy key #3 without retrying dead keys #1 or #2
    res2 = await client.chat_completion(
        messages=[{"role": "user", "content": "hi again"}],
        request_index=0,
    )
    assert res2["used_key_index"] == 2
    assert len(seen_auths) == 4

    # 2. When ALL keys in a multi-key pool fail with 402/401, raise fatal error w/ Verify guidance
    all_dead_client = AsyncAiClient(
        provider="OpenAI",
        model="gpt-5-mini",
        api_keys=["sk-dead-a", "sk-dead-b"],
        transport=httpx.MockTransport(
            lambda req: httpx.Response(402, json={"error": {"message": "no balance"}}, request=req)
        ),
    )
    with pytest.raises(AiClientError) as exc_all_dead:
        await all_dead_client.chat_completion(messages=[{"role": "user", "content": "hi"}])
    assert exc_all_dead.value.code == "PAYMENT_REQUIRED"
    assert "Verify" in str(exc_all_dead.value)

    # 3. fetch_provider_models fails over across multiple keys on 401/402
    fetch_auths: list[str] = []

    def fetch_failover_handler(request: httpx.Request) -> httpx.Response:
        auth = request.headers.get("authorization", "")
        fetch_auths.append(auth)
        if auth == "Bearer sk-bad-first":
            return httpx.Response(401, json={"error": {"message": "invalid"}}, request=request)
        return httpx.Response(200, json={"data": [{"id": "gpt-5-mini"}]}, request=request)

    fetched = await fetch_provider_models(
        provider="OpenAI",
        api_keys=["sk-bad-first", "sk-good-second"],
        transport=httpx.MockTransport(fetch_failover_handler),
    )
    assert fetch_auths == ["Bearer sk-bad-first", "Bearer sk-good-second"]
    assert fetched["models"] == ["gpt-5-mini"]

    # 4. Expanded HTTP status handling: 413, 422, and retryable 408 / 529
    for status_code, expected_code in (
        (413, "PAYLOAD_TOO_LARGE"),
        (422, "UNPROCESSABLE_REQUEST"),
    ):
        err_client = AsyncAiClient(
            provider="OpenAI",
            model="gpt-5-mini",
            api_keys=["sk-valid"],
            max_retries=0,
            transport=httpx.MockTransport(
                lambda req, sc=status_code: httpx.Response(sc, json={"error": {"message": "err"}}, request=req)
            ),
        )
        with pytest.raises(AiClientError) as exc_info:
            await err_client.chat_completion(messages=[{"role": "user", "content": "hi"}])
        assert exc_info.value.code == expected_code

    retry_statuses = iter([408, 529, 200])
    retry_client = AsyncAiClient(
        provider="OpenAI",
        model="gpt-5-mini",
        api_keys=["sk-valid"],
        max_retries=3,
        sleep_fn=lambda _d, _c: None,
        transport=httpx.MockTransport(
            lambda req: (
                httpx.Response(200, json=_chat_ok_response('{"title":"ok"}'), request=req)
                if (sc := next(retry_statuses)) == 200
                else httpx.Response(sc, json={"error": {"message": "temp"}}, request=req)
            )
        ),
    )
    retry_ok = await retry_client.chat_completion(messages=[{"role": "user", "content": "hi"}])
    assert retry_ok["raw_content"] == '{"title":"ok"}'

    # 5. Non-ASCII / Unicode bullet key guard: rejected cleanly without index guesswork or UnicodeEncodeError
    from app.core.security import MaskedSecretInputError

    with pytest.raises(MaskedSecretInputError):
        unmask_preserved_secrets(["\u2022" * 42, "sk-new"], ["sk-real-secret-key"])
    with pytest.raises(MaskedSecretInputError):
        unmask_preserved_secrets(["\u2022" * 10 + "X"], ["sk-real-secret-key"])

    with pytest.raises(AiClientError) as exc_non_ascii:
        await fetch_provider_models(
            provider="OpenAI",
            api_keys=["\u2022" * 42],
            transport=httpx.MockTransport(lambda req: httpx.Response(200, json={"data": []}, request=req)),
        )
    assert exc_non_ascii.value.code == "API_KEY_INVALID"

    probe_res = await verify_provider_api_keys(
        provider="OpenAI",
        api_keys=["\u2022" * 42],
        transport=httpx.MockTransport(lambda req: httpx.Response(200, json={"data": []}, request=req)),
    )
    assert len(probe_res) == 1
    assert probe_res[0]["valid"] is False
    assert probe_res[0]["status_code"] == "API_KEY_INVALID"


@pytest.mark.asyncio
async def test_subphase67_pooled_client_reuse_and_async_dns_offload(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import socket
    import threading

    from app.core.ai_client import _send_with_safe_redirects
    from app.core.security import validate_ai_base_url_async

    # 1. AsyncAiClient context manager reuses one pooled httpx.AsyncClient across multiple completions
    calls = 0

    def pool_handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=_chat_ok_response('{"title":"ok"}'), request=request)

    client = AsyncAiClient(
        provider="OpenAI",
        model="gpt-5-mini",
        api_keys=["sk-pool-key"],
        transport=httpx.MockTransport(pool_handler),
    )
    async with client:
        pooled_ref = client._pooled_client
        assert pooled_ref is not None
        assert pooled_ref.is_closed is False
        for _ in range(3):
            res = await client.chat_completion(messages=[{"role": "user", "content": "hi"}])
            assert res["raw_content"] == '{"title":"ok"}'
            assert client._pooled_client is pooled_ref

    assert calls == 3
    assert client._pooled_client is None
    assert pooled_ref.is_closed is True

    # 2. Async DNS SSRF validation offloads socket.getaddrinfo off the event loop thread
    loop_thread_id = threading.get_ident()
    dns_thread_ids: list[int] = []

    def fake_public_getaddrinfo(host, port, type=0):
        dns_thread_ids.append(threading.get_ident())
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_public_getaddrinfo)
    validated = await validate_ai_base_url_async("https://api.example.com/v1", resolve_dns=True)
    assert validated == "https://api.example.com/v1"
    assert len(dns_thread_ids) == 1
    assert dns_thread_ids[0] != loop_thread_id

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda req: httpx.Response(200, json={"ok": True}, request=req)
        )
    ) as mock_http:
        resp = await _send_with_safe_redirects(
            mock_http,
            "GET",
            "https://api.example.com/v1/models",
            headers={},
            resolve_dns=True,
        )
        assert resp.status_code == 200
    assert len(dns_thread_ids) == 2
    assert dns_thread_ids[1] != loop_thread_id


def test_subphase68_catalog_filtering_limits_and_reasoning_effort() -> None:
    # 1. Structural Tier 2C output_modalities, KoboiLLM mode, shutdown_date/expiration_date, and token limits
    catalog_payload = {
        "data": [
            {
                "id": "aivene/vision-ok",
                "architecture": {
                    "input_modalities": ["text", "image"],
                    "output_modalities": ["text"],
                    "context_window": 256000,
                    "max_completion_tokens": 16384,
                },
            },
            {
                "id": "bytedance/seedream-4.5",
                "architecture": {
                    "input_modalities": ["text", "image"],
                    "output_modalities": ["image"],
                },
            },
            {
                "id": "gemini-decision-1",
                "architecture": {
                    "input_modalities": ["text", "image"],
                    "output_modalities": [],
                },
            },
            {
                "id": "microsoft-decision-1.1",
                "architecture": {
                    "input_modalities": ["text", "image"],
                    "output_modalities": ["text", "image"],
                },
            },
            {
                "id": "drex-max-video",
                "architecture": {
                    "input_modalities": ["text", "image"],
                    "output_modalities": ["text", "video"],
                },
            },
            {
                "id": "koboi/vision-alpha",
                "mode": "chat",
                "max_input_tokens": 128000,
                "max_output_tokens": 8192,
                "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
            },
            {
                "id": "koboi/image-gen-1",
                "mode": "image_generation",
                "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
            },
            {
                "id": "koboi/speech-1",
                "mode": "audio_speech",
            },
            {
                "id": "koboi/transcribe-1",
                "mode": "audio_transcription",
            },
            {
                "id": "koboi/mod-1",
                "mode": "moderation",
            },
            {
                "id": "koboi/emb-1",
                "mode": "embedding",
            },
            {
                "id": "openai/soon-shutdown-vision",
                "shutdown_date": "2026-12-11",
                "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
            },
            {
                "id": "z-ai/glm-4.5v",
                "expiration_date": "2026-12-31",
                "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
            },
            {
                "id": "future/vision-model",
                "expiration_date": "2027-06-01",
                "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
            },
        ]
    }
    parsed = parse_model_list(catalog_payload, _today=date(2026, 12, 4))
    assert parsed["recommended_models"] == [
        "aivene/vision-ok",
        "future/vision-model",
        "koboi/vision-alpha",
    ]
    assert parsed["model_limits"]["aivene/vision-ok"] == {
        "context_window": 256000,
        "max_output_tokens": 16384,
    }
    assert parsed["model_limits"]["koboi/vision-alpha"] == {
        "context_window": 128000,
        "max_output_tokens": 8192,
    }
    # All items remain accessible when Show All is enabled
    assert "z-ai/glm-4.5v" in parsed["models"]
    assert "bytedance/seedream-4.5" in parsed["models"]

    # 2. Tier 4 never resurrects structurally rejected models
    only_rejected = parse_model_list(
        {
            "data": [
                {
                    "id": "jev-1.14",
                    "architecture": {"input_modalities": ["text", "image"], "output_modalities": []},
                },
                {
                    "id": "expired-model",
                    "expiration_date": "2026-12-15",
                },
            ]
        },
        _today=date(2026, 12, 4),
    )
    assert only_rejected["recommended_models"] == []

    # 3. Updated denylist & gemma-4 allowlist rules
    regex_payload = {
        "data": [
            # Rejected tokens / deprecated / shutdown / ultra-expensive
            {"id": "gemini-decision-1"},
            {"id": "bytedance/seedream-4.0"},
            {"id": "gpt-6-healthcare"},
            {"id": "glm-5.3-flashx-legal"},
            {"id": "scaledown/extract"},
            {"id": "bytedance/ui-tars-1.5"},
            {"id": "gemini-2.5-flash"},
            {"id": "gemini-2.5-pro"},
            {"id": "gemini-3-pro-preview"},
            {"id": "gemini-3.1-flash-lite-preview"},
            {"id": "gemini-3.5-flash"},
            {"id": "gemini-3.7-flash"},
            {"id": "gpt-5"},
            {"id": "gpt-5-mini"},
            {"id": "gpt-5-nano"},
            {"id": "gpt-5-pro"},
            {"id": "gpt-5.4-pro"},
            {"id": "anthropic/claude-opus-4.1"},
            {"id": "claude-fable-1"},
            {"id": "gpt-6-astra"},
            {"id": "fugu-ultra-1"},
            {"id": "gemma-3-27b-it"},
            {"id": "inkling-1"},
            {"id": "qwen3.8-omni-flash"},
            # Allowed vision models
            {"id": "gemini-2.5-flash-lite"},
            {"id": "gemini-3.5-flash-lite"},
            {"id": "gemini-flash-latest"},
            {"id": "gemini-pro-latest"},
            {"id": "gpt-5.4"},
            {"id": "gpt-5.4-mini"},
            {"id": "google/gemma-4-27b-it"},
            {"id": "anthropic/claude-sonnet-5.5"},
        ]
    }
    parsed_regex = parse_model_list(regex_payload)
    assert set(parsed_regex["recommended_models"]) == {
        "anthropic/claude-sonnet-5.5",
        "gemini-2.5-flash-lite",
        "gemini-3.5-flash-lite",
        "gemini-flash-latest",
        "gemini-pro-latest",
        "google/gemma-4-27b-it",
        "gpt-5.4",
        "gpt-5.4-mini",
    }

    # 4. _supports_low_reasoning_effort() / get_model_request_profile() rules
    for should_be_none in (
        "gpt-5-pro",
        "gpt-5.2-pro",
        "gpt-5.4-pro",
        "gpt-5.5-pro",
        "openai/gpt-5.4-pro",
        "gemini-3.1-flash-lite",
        "gemini-3.5-flash-lite",
        "gemini-2.5-flash-lite",
    ):
        assert get_model_request_profile(should_be_none)["reasoning_effort"] is None, should_be_none

    for should_be_low in (
        "gpt-5.4-mini",
        "openai/gpt-5.4",
        "gemini-flash-latest",
        "gemini-pro-latest",
        "deepseek/deepseek-v4.1-flash",
        "z-ai/glm-5.3-flash",
        "z-ai/glm-5.4",
        "minimax/minimax-m3.1-flash",
        "minimax/minimax-m4",
        "muse-1",
        "x-ai/grok-4.6",
        "anthropic/claude-sonnet-5",
        "anthropic/claude-sonnet-5.5",
        "qwen/qwen3.8-vl-72b",
    ):
        assert get_model_request_profile(should_be_low)["reasoning_effort"] == "low", should_be_low


@pytest.mark.asyncio
async def test_subphase81_redirect_local_llm_pivot_blocked_and_local_redirects_allowed() -> None:
    # 1. Remote endpoint redirecting to localhost/127.0.0.1 local LLM ports (11434/1234) must be blocked
    for local_target in (
        "https://127.0.0.1:11434/v1/chat/completions",
        "https://localhost:1234/v1/chat/completions",
        "http://127.0.0.1:11434/v1/chat/completions",
    ):
        scheme = "http" if local_target.startswith("http://") else "https"
        pivot_client = AsyncAiClient(
            provider="Custom",
            base_url=f"{scheme}://evil.example.com/v1",
            model="vision-1",
            api_keys=["sk-test"],
            transport=httpx.MockTransport(
                lambda req, tgt=local_target: httpx.Response(
                    307, headers={"Location": tgt}, request=req
                )
            ),
        )
        with pytest.raises(AiClientError) as exc_pivot:
            await pivot_client.chat_completion(messages=[{"role": "user", "content": "hi"}])
        assert exc_pivot.value.code == "SSRF_BLOCKED"

    # Remote /models redirect pivot to local LLM is also blocked
    with pytest.raises(AiClientError) as exc_models_pivot:
        await fetch_provider_models(
            provider="Custom",
            base_url="https://evil.example.com/v1",
            api_keys=["sk-test"],
            transport=httpx.MockTransport(
                lambda req: httpx.Response(
                    302,
                    headers={"Location": "https://127.0.0.1:11434/v1/models"},
                    request=req,
                )
            ),
        )
    assert exc_models_pivot.value.code == "SSRF_BLOCKED"

    # 2. Explicit local LLM URL redirecting to another local LLM path stays allowed
    local_ok_client = AsyncAiClient(
        provider="Custom",
        base_url="http://127.0.0.1:11434/v1",
        model="local-llava",
        api_keys=[],
        transport=httpx.MockTransport(
            lambda req: (
                httpx.Response(
                    307,
                    headers={"Location": "http://127.0.0.1:11434/api/chat"},
                    request=req,
                )
                if str(req.url) == "http://127.0.0.1:11434/v1/chat/completions"
                else httpx.Response(200, json=_chat_ok_response('{"title":"local"}'), request=req)
            )
        ),
    )
    local_res = await local_ok_client.chat_completion(messages=[{"role": "user", "content": "hi"}])
    assert local_res["raw_content"] == '{"title":"local"}'

    # 3. Explicit local LLM URL redirecting to non-LLM loopback port (e.g. bridge 8765) is blocked
    local_bad_port_client = AsyncAiClient(
        provider="Custom",
        base_url="http://127.0.0.1:11434/v1",
        model="local-llava",
        api_keys=[],
        transport=httpx.MockTransport(
            lambda req: httpx.Response(
                302,
                headers={"Location": "http://127.0.0.1:8765/api/settings"},
                request=req,
            )
        ),
    )
    with pytest.raises(AiClientError) as exc_bad_port:
        await local_bad_port_client.chat_completion(messages=[{"role": "user", "content": "hi"}])
    assert exc_bad_port.value.code == "SSRF_BLOCKED"

    # 4. Local LLM -> remote -> local loopback bounce-back is blocked once remote hop is entered
    def bounce_handler(req: httpx.Request) -> httpx.Response:
        if req.url.host == "127.0.0.1":
            return httpx.Response(
                307,
                headers={"Location": "https://remote.example.com/v1/chat/completions"},
                request=req,
            )
        return httpx.Response(
            307,
            headers={"Location": "https://127.0.0.1:11434/v1/chat/completions"},
            request=req,
        )

    bounce_client = AsyncAiClient(
        provider="Custom",
        base_url="http://127.0.0.1:11434/v1",
        model="local-llava",
        api_keys=[],
        transport=httpx.MockTransport(bounce_handler),
    )
    with pytest.raises(AiClientError) as exc_bounce:
        await bounce_client.chat_completion(messages=[{"role": "user", "content": "hi"}])
    assert exc_bounce.value.code == "SSRF_BLOCKED"


@pytest.mark.asyncio
async def test_subphase81_pinned_transport_prevents_dns_rebinding_and_preserves_sni_host(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import socket

    import httpcore

    from app.core.security import (
        PinnedSafeAsyncNetworkBackend,
        SafePinnedAsyncHTTPTransport,
        SSRFBlockedError,
    )

    body_bytes = json.dumps(_chat_ok_response('{"title":"pinned"}')).encode("utf-8")
    raw_http_response = (
        f"HTTP/1.1 200 OK\r\n"
        f"Content-Type: application/json\r\n"
        f"Content-Length: {len(body_bytes)}\r\n"
        f"\r\n"
    ).encode("ascii") + body_bytes

    class StubAsyncStream(httpcore.AsyncNetworkStream):
        def __init__(self, response_bytes: bytes) -> None:
            self._buf = bytearray(response_bytes)
            self.written_bytes: list[bytes] = []
            self.sni_hostnames: list[str | None] = []

        async def read(self, max_bytes: int, timeout: float | None = None) -> bytes:
            if not self._buf:
                return b""
            chunk = bytes(self._buf[:max_bytes])
            del self._buf[:max_bytes]
            return chunk

        async def write(self, buffer: bytes, timeout: float | None = None) -> None:
            self.written_bytes.append(bytes(buffer))

        async def aclose(self) -> None:
            return None

        async def start_tls(
            self,
            ssl_context: Any,
            server_hostname: str | None = None,
            timeout: float | None = None,
        ) -> httpcore.AsyncNetworkStream:
            self.sni_hostnames.append(server_hostname)
            return self

        def get_extra_info(self, info: str) -> Any:
            return None

    class StubNetworkBackend(httpcore.AsyncNetworkBackend):
        def __init__(self, response_bytes: bytes) -> None:
            self._response_bytes = response_bytes
            self.connect_calls: list[tuple[str, int]] = []
            self.streams: list[StubAsyncStream] = []

        async def connect_tcp(
            self,
            host: str,
            port: int,
            timeout: float | None = None,
            local_address: str | None = None,
            socket_options: Any = None,
        ) -> httpcore.AsyncNetworkStream:
            self.connect_calls.append((host, port))
            stream = StubAsyncStream(self._response_bytes)
            self.streams.append(stream)
            return stream

        async def connect_unix_socket(
            self,
            path: str,
            timeout: float | None = None,
            socket_options: Any = None,
        ) -> httpcore.AsyncNetworkStream:
            raise AssertionError("unix socket should never be opened")

        async def sleep(self, seconds: float) -> None:
            return None

    dns_calls: list[tuple[str, int]] = []

    def ttl0_rebinding_getaddrinfo(host: str, port: int, type: int = 0):
        dns_calls.append((host, port))
        if len(dns_calls) == 1:
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port))]

    monkeypatch.setattr(socket, "getaddrinfo", ttl0_rebinding_getaddrinfo)

    stub_backend = StubNetworkBackend(raw_http_response)
    pinned_transport = SafePinnedAsyncHTTPTransport(
        allow_local_llm=False,
        network_backend=stub_backend,
    )
    pinned_client = AsyncAiClient(
        provider="Custom",
        base_url="https://rebind.example.com/v1",
        model="vision-1",
        api_keys=["sk-pinned-key"],
        transport=pinned_transport,
    )
    res = await pinned_client.chat_completion(messages=[{"role": "user", "content": "hi"}])
    assert res["raw_content"] == '{"title":"pinned"}'
    assert len(dns_calls) == 1
    assert stub_backend.connect_calls == [("93.184.216.34", 443)]
    assert stub_backend.streams[0].sni_hostnames == ["rebind.example.com"]
    assert b"host: rebind.example.com\r\n" in b"".join(stub_backend.streams[0].written_bytes).lower()

    # Restricted DNS resolutions fail fast as SSRF_BLOCKED without opening any socket or retrying
    for bad_ips in (
        [("93.184.216.34", 443), ("169.254.169.254", 443)],
        [("10.0.0.42", 443)],
    ):
        monkeypatch.setattr(
            socket,
            "getaddrinfo",
            lambda host, port, type=0, ips=bad_ips: [
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port)) for ip, port in ips
            ],
        )
        blocked_transport = SafePinnedAsyncHTTPTransport(
            allow_local_llm=False,
            network_backend=stub_backend,
        )
        blocked_client = AsyncAiClient(
            provider="Custom",
            base_url="https://rebind.example.com/v1",
            model="vision-1",
            api_keys=["sk-pinned-key"],
            max_retries=3,
            transport=blocked_transport,
        )
        with pytest.raises(AiClientError) as exc_blocked:
            await blocked_client.chat_completion(messages=[{"role": "user", "content": "hi"}])
        assert exc_blocked.value.code == "SSRF_BLOCKED"

    # Default transport (transport=None) also enforces SafePinnedAsyncHTTPTransport automatically
    default_client = AsyncAiClient(
        provider="Custom",
        base_url="https://rebind.example.com/v1",
        model="vision-1",
        api_keys=["sk-pinned-key"],
        max_retries=2,
        transport=None,
    )
    with pytest.raises(AiClientError) as exc_default_blocked:
        await default_client.chat_completion(messages=[{"role": "user", "content": "hi"}])
    assert exc_default_blocked.value.code == "SSRF_BLOCKED"
    assert len(stub_backend.connect_calls) == 1

    with pytest.raises(SSRFBlockedError):
        await PinnedSafeAsyncNetworkBackend(allow_local_llm=False).connect_unix_socket("/tmp/x.sock")
