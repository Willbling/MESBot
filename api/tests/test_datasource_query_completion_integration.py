"""Opt-in task and transport coverage for completed automatic datasource queries."""

import json
from types import SimpleNamespace

import pytest
import test_table_parameters_integration as contracts
from langchain_core.messages import AIMessageChunk
from sqlmodel import Session
from test_embedding_parameters_integration import (  # noqa: F401
    knowledge_environment,
    pytestmark,
)
from test_query_embedding import embedding_model

from apps.ai_model.embedding import EmbeddingModelCache
from apps.chat.models.chat_model import Chat, ChatRecord

table_environment = contracts.table_environment


def is_completion_request(messages):
    try:
        transcript = json.loads(messages[-1].content)
    except (ValueError, TypeError):
        return False
    return (
        isinstance(transcript, dict)
        and isinstance(transcript.get("history"), list)
        and isinstance(transcript.get("current"), dict)
    )


def test_completed_intent_selects_source_then_preserves_original_sql_question(
    table_environment, monkeypatch
):
    database, client, ds_id = table_environment
    contracts.add_datasource_candidates(database)
    contracts.configure(
        client, datasource_count=1, table_count=3, keyword_enabled=False, enabled=False
    )
    calls = []
    model = embedding_model(limit=512)

    def encode(query):
        calls.append(query)
        return [1, 0] if "sales" in query else [0, 1]

    model.embed_query = encode
    monkeypatch.setattr(EmbeddingModelCache, "get_model", lambda: model)
    current = contracts.task(database, None, question="and last year?")
    completed = "sales totals last year excluding refunds"
    contexts = []

    def stream(messages):
        context = "\n".join(m.content for m in messages)
        contexts.append(context)
        if len(contexts) == 1:
            yield AIMessageChunk(content=json.dumps({"question": completed}))
        elif "【Schema】" in context:
            yield AIMessageChunk(
                content=json.dumps(
                    {
                        "success": True,
                        "sql": "SELECT id FROM vector_beta",
                        "tables": ["vector_beta"],
                    }
                )
            )
        else:
            assert completed in context
            assert "accessible" in context
            assert "second_candidate" not in context
            assert "foreign_workspace" not in context
            yield AIMessageChunk(content=json.dumps({"id": ds_id}))

    current.llm = SimpleNamespace(stream=stream)
    contracts.run(current)
    assert calls[0] == completed
    assert len(contexts) == 3
    assert "and last year?" in contexts[-1]
    assert current.chat_question.question == "and last year?"
    with Session(database) as session:
        assert session.get(Chat, current.chat_question.chat_id).datasource == ds_id
        assert (
            session.get(ChatRecord, current.record.id).sql
            == "SELECT id FROM vector_beta"
        )


def test_overlong_completion_keeps_all_workspace_candidates(
    table_environment, monkeypatch, caplog
):
    database, client, ds_id = table_environment
    contracts.add_datasource_candidates(database)
    contracts.configure(
        client, datasource_count=1, table_count=3, keyword_enabled=False, enabled=False
    )
    calls = []
    monkeypatch.setattr(
        EmbeddingModelCache, "get_model", lambda: embedding_model(limit=5, calls=calls)
    )
    current = contracts.task(database, None, question="short")
    completed = "a a a a"
    contexts = []

    def stream(messages):
        context = "\n".join(m.content for m in messages)
        contexts.append(context)
        if len(contexts) == 1:
            result = {"question": completed}
        elif "【Schema】" in context:
            result = {
                "success": True,
                "sql": "SELECT id FROM vector_beta",
                "tables": ["vector_beta"],
            }
        else:
            assert completed in context
            assert "accessible" in context and "second_candidate" in context
            assert "foreign_workspace" not in context
            result = {"id": ds_id}
        yield AIMessageChunk(content=json.dumps(result))

    current.llm = SimpleNamespace(stream=stream)
    contracts.run(current)
    assert completed not in calls
    assert '"stage": "datasource"' in caplog.text
    assert '"reason": "query_too_long"' in caplog.text


@pytest.mark.parametrize("scope", ["workspace", "assistant"])
def test_model_cannot_select_source_outside_allowed_candidates(
    table_environment, scope
):
    from apps.chat.models.chat_model import ChatFinishStep
    from apps.datasource.models.datasource import CoreDatasource

    database, client, ds_id = table_environment
    contracts.add_datasource_candidates(database)
    contracts.configure(
        client, table_enabled=False, keyword_enabled=False, enabled=False
    )
    assistant = None
    with Session(database) as session:
        denied = session.query(CoreDatasource).filter(CoreDatasource.oid == 2).one().id
        if scope == "assistant":
            denied = (
                session.query(CoreDatasource)
                .filter(CoreDatasource.name == "second_candidate")
                .one()
                .id
            )
            extra = CoreDatasource(
                name="also_public", description="test", type="pg", oid=1
            )
            session.add(extra)
            session.commit()
            assistant = SimpleNamespace(
                type=0,
                id=99,
                oid=1,
                online=False,
                configuration=json.dumps({"oid": 1, "public_list": [ds_id, extra.id]}),
            )
    current = contracts.task(database, None, assistant=assistant)
    contexts = []

    def stream(messages):
        context = "\n".join(m.content for m in messages)
        contexts.append(context)
        result = {"question": "sales"} if len(contexts) == 1 else {"id": denied}
        yield AIMessageChunk(content=json.dumps(result))

    current.llm = SimpleNamespace(stream=stream)
    result = list(
        current.run_task(
            in_chat=False, stream=False, finish_step=ChatFinishStep.GENERATE_SQL
        )
    )
    assert result[-1]["success"] is False
    assert len(contexts) == 2
    assert "foreign_workspace" not in contexts[1]
    if scope == "assistant":
        assert "second_candidate" not in contexts[1]
        assert "also_public" in contexts[1]
    with Session(database) as session:
        assert session.get(Chat, current.chat_question.chat_id).datasource is None
        assert session.get(ChatRecord, current.record.id).sql is None


class EntryProvider:
    def __init__(self, ds_id, *, sink=None):
        self.ds_id = ds_id
        self.calls = []
        self.sink = sink

    def stream(self, messages):
        context = "\n".join(str(m.content) for m in messages)
        if is_completion_request(messages):
            stage = "completion"
            result = {"question": "sales totals last year excluding refunds"}
        elif "SELECT id FROM vector_beta" in " ".join(
            str(messages[-1].content).split()
        ):
            stage = "chart"
            result = {"type": "table", "columns": [{"name": "id", "value": "id"}]}
        elif "【Schema】" in context:
            stage = "sql"
            result = {
                "success": True,
                "sql": "SELECT id FROM vector_beta",
                "tables": ["vector_beta"],
            }
        else:
            stage = "datasource"
            result = {"id": self.ds_id}
        event = {"stage": stage, "context": context}
        self.calls.append(event)
        if self.sink:
            self.sink(event)
        yield AIMessageChunk(
            content=json.dumps(result),
            usage_metadata={
                "input_tokens": 20,
                "output_tokens": 10,
                "total_tokens": 30,
            },
        )


@pytest.mark.parametrize("original,limit", [("sales original", 512), ("a a a a", 5)])
def test_failed_completion_uses_original_for_source_selection(
    table_environment, monkeypatch, caplog, original, limit
):
    database, client, ds_id = table_environment
    contracts.add_datasource_candidates(database)
    contracts.configure(
        client, datasource_count=1, table_count=3, keyword_enabled=False, enabled=False
    )
    calls = []
    monkeypatch.setattr(
        EmbeddingModelCache,
        "get_model",
        lambda: embedding_model(limit=limit, calls=calls),
    )
    current = contracts.task(database, None, question=original)
    provider = EntryProvider(ds_id)

    def stream(messages):
        if is_completion_request(messages):
            raise RuntimeError("controlled completion failure")
        if limit == 5 and "【Schema】" not in "\n".join(m.content for m in messages):
            assert calls == []
        yield from provider.stream(messages)

    current.llm = SimpleNamespace(stream=stream)
    contracts.run(current)
    if limit == 5:
        assert "second_candidate" in provider.calls[0]["context"]
        assert '"reason": "query_too_long"' in caplog.text
    else:
        assert calls[0] == original
        assert "second_candidate" not in provider.calls[0]["context"]
    assert "foreign_workspace" not in provider.calls[0]["context"]
    assert original in provider.calls[0]["context"]
    assert '"reason": "model_error"' in caplog.text


def test_single_and_no_candidate_do_not_call_datasource_model_or_vectors(
    table_environment, monkeypatch
):
    from apps.chat.models.chat_model import ChatFinishStep

    database, client, ds_id = table_environment
    contracts.configure(
        client, enabled=False, table_enabled=False, keyword_enabled=False
    )
    monkeypatch.setattr(
        EmbeddingModelCache,
        "get_model",
        lambda: (_ for _ in ()).throw(AssertionError("unexpected embedding")),
    )
    current = contracts.task(database, None)
    provider = EntryProvider(ds_id)
    current.llm = provider
    contracts.run(current)
    assert [call["stage"] for call in provider.calls] == ["completion", "sql"]
    assistant = SimpleNamespace(
        type=0,
        id=99,
        oid=1,
        online=False,
        configuration=json.dumps({"oid": 1, "public_list": []}),
    )
    denied = contracts.task(database, None, assistant=assistant)
    provider = EntryProvider(ds_id)
    denied.llm = provider
    result = list(
        denied.run_task(
            in_chat=False, stream=False, finish_step=ChatFinishStep.GENERATE_SQL
        )
    )
    assert result[-1]["success"] is False
    assert [call["stage"] for call in provider.calls] == ["completion"]
