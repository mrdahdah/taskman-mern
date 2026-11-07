"""Claude through DocuMind's native Anthropic provider."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.config import load_settings
from app.contracts import WorkspaceLlm
from app.engine import ANTHROPIC_MIN_MAX_TOKENS, _anthropic_kwargs, _plain_text_answer

CLAUDE = {"provider": "anthropic", "model": "claude-opus-5-5", "apiKey": "sk-ant-test", "baseUrl": "https://api.anthropic.com"}


def test_the_provider_defaults_to_the_openai_compatible_one() -> None:
    llm = WorkspaceLlm.model_validate({"model": "qwen-plus", "apiKey": "k", "baseUrl": "https://example.test/v1"})
    assert llm.provider == "custom"


def test_an_unknown_provider_is_refused() -> None:
    with pytest.raises(ValueError):
        WorkspaceLlm.model_validate({**CLAUDE, "provider": "gemini"})


def test_claude_uses_the_sdk_anthropic_provider_with_the_workspace_key() -> None:
    kwargs = load_settings({}).engine_kwargs(WorkspaceLlm.model_validate(CLAUDE))
    assert kwargs["llm_provider"] == "anthropic"
    assert kwargs["anthropic_api_key"] == "sk-ant-test"
    assert kwargs["default_llm_model"] == "claude-opus-5-5"
    assert "custom_llm_api_key" not in kwargs


def test_openai_compatible_workspaces_keep_the_custom_provider() -> None:
    llm = WorkspaceLlm.model_validate({**CLAUDE, "provider": "custom", "baseUrl": "https://example.test/v1"})
    kwargs = load_settings({}).engine_kwargs(llm)
    assert kwargs["llm_provider"] == "custom"
    assert kwargs["custom_llm_base_url"] == "https://example.test/v1"


def test_sampling_parameters_claude_rejects_are_dropped_and_thinking_gets_room() -> None:
    cleaned = _anthropic_kwargs({"temperature": 0.7, "top_p": 1.0, "top_k": 5, "max_tokens": 4096, "max_retries": 0})
    assert cleaned == {"max_tokens": ANTHROPIC_MIN_MAX_TOKENS, "max_retries": 0}
    assert _anthropic_kwargs({"max_tokens": 32_000})["max_tokens"] == 32_000


def test_a_block_list_answer_becomes_its_text() -> None:
    answer = SimpleNamespace(content=[
        {"type": "thinking", "thinking": "", "signature": "s"},
        {"type": "text", "text": '{"project":'},
        {"type": "text", "text": ' "x"}'},
    ])
    assert _plain_text_answer(answer).content == '{"project": "x"}'


def test_a_plain_string_answer_is_left_alone() -> None:
    answer = SimpleNamespace(content="already text")
    assert _plain_text_answer(answer) is answer
    assert answer.content == "already text"


def test_the_engine_writes_only_inside_the_request_directory(tmp_path, monkeypatch) -> None:
    captured: dict = {}

    class FakeDocuMind:
        def __init__(self, **kwargs):
            captured.update(kwargs)

    monkeypatch.setattr("app.engine._documind_class", lambda: FakeDocuMind)
    from app.engine import create_engine

    create_engine(load_settings({}), tmp_path, WorkspaceLlm.model_validate(CLAUDE))
    for key in ("storage_local_path", "log_file", "database_path"):
        assert str(captured[key]).startswith(str(tmp_path)), key


def test_a_read_only_working_directory_is_swapped_for_a_temporary_one(tmp_path, monkeypatch) -> None:
    import os
    from pathlib import Path

    from app import engine

    read_only = tmp_path / "var-task"
    read_only.mkdir()
    monkeypatch.chdir(read_only)
    monkeypatch.setattr(engine.tempfile, "gettempdir", lambda: str(tmp_path / "tmp"))
    real_mkdir = Path.mkdir

    def refuse_inside_read_only(self, *args, **kwargs):
        if str(self).startswith(str(read_only)):
            raise OSError(30, "Read-only file system")
        return real_mkdir(self, *args, **kwargs)

    monkeypatch.setattr(Path, "mkdir", refuse_inside_read_only)
    moved_to = engine.ensure_writable_workdir()
    assert moved_to == tmp_path / "tmp" / engine.RUNTIME_DIR_NAME
    assert Path(os.getcwd()) == moved_to


def test_a_writable_working_directory_is_kept(tmp_path, monkeypatch) -> None:
    from app import engine

    monkeypatch.chdir(tmp_path)
    assert engine.ensure_writable_workdir() == tmp_path
