import json

import pytest

from memory_store import LocalVectorMemory, Mem0MemoryAdapter, tokenize


@pytest.fixture
def path(tmp_path):
    return tmp_path / "memories.json"


def memories(store, user="u"):
    return [r["memory"] for r in store.get_all(user)]


@pytest.mark.parametrize(
    "old, new",
    [
        ("I live in Delhi.", "I live in London."),
        ("I live in Delhi", "I now live in London!"),
        ("My name is Ana.", "My name is Maria."),
        ("My favourite editor is Vim.", "My favorite editor is Emacs."),
    ],
)
def test_new_value_replaces_old(path, old, new):
    store = LocalVectorMemory(path)
    store.add(old, "u")
    assert store.add(new, "u")["event"] == "UPDATED"
    assert memories(store) == [new]


@pytest.mark.parametrize(
    "first, second",
    [
        ("My name is Ana and I study maths.", "My name is Maria."),
        ("I live in Delhi during college breaks.", "I live in Jaipur."),
        ("My favorite editor is Vim.", "My favorite food is pizza."),
        ("I like tea.", "I like coffee."),
    ],
)
def test_unrelated_facts_are_both_kept(path, first, second):
    store = LocalVectorMemory(path)
    store.add(first, "u")
    store.add(second, "u")
    assert memories(store) == [first, second]


def test_users_are_isolated(path):
    store = LocalVectorMemory(path)
    record = store.add("I live in Delhi.", "a")["record"]
    store.add("I live in London.", "b")
    assert memories(store, "a") == ["I live in Delhi."]
    assert not store.delete(record["id"], "b")
    assert store.delete(record["id"], "a")
    assert memories(store, "a") == []


@pytest.mark.parametrize("content", [b'[{"memory": "I like', b"\xff\xfe\x00", b'{"not": "a list"}'])
def test_unreadable_file_is_backed_up(path, content):
    path.write_bytes(content)
    store = LocalVectorMemory(path)
    store.add("I like coffee", "u")
    backups = list(path.parent.glob("*.corrupt"))
    assert [b.read_bytes() for b in backups] == [content]
    assert len(json.loads(path.read_text(encoding="utf-8"))) == 1


def test_open_sessions_do_not_overwrite_each_other(path):
    first, second = LocalVectorMemory(path), LocalVectorMemory(path)
    first.add("I like tea", "u")
    second.add("I use Linux daily", "u")
    assert memories(first) == memories(second) == ["I like tea", "I use Linux daily"]


def test_failed_save_keeps_previous_data(path):
    store = LocalVectorMemory(path)
    store.add("I like tea", "u")
    with pytest.raises(TypeError):
        store.add("I like coffee", "u", metadata={"bad": object()})
    assert memories(LocalVectorMemory(path)) == ["I like tea"]
    assert list(path.parent.iterdir()) == [path]


def test_tokenize_handles_other_scripts_and_language_names():
    assert tokenize("मुझे चाय पसंद है") == ["मुझे", "चाय", "पसंद", "है"]
    assert tokenize("I love café in Zürich") == ["love", "café", "zürich"]
    assert tokenize("C++ and C#") == ["c++", "c#"]


class FakeMem0:
    """Keyword signatures follow mem0ai 2.x, which rejects a top-level user_id when reading."""

    def __init__(self, pages):
        self.pages = pages
        self.deleted = []

    def search(self, query, *, filters, top_k):
        assert filters == {"user_id": "u"}
        return {"results": [{"id": 1, "memory": "I like tea", "score": None}][:top_k]}

    def get_all(self, *, filters, page=1, page_size=100, top_k=20):
        assert filters == {"user_id": "u"}
        return {"results": self.pages[page - 1], "next": "url" if page < len(self.pages) else None}

    def delete(self, memory_id):
        self.deleted.append(memory_id)


@pytest.mark.parametrize("backend, pages", [("mem0-cloud", 2), ("mem0-local", 1)])
def test_mem0_adapter(backend, pages):
    adapter = Mem0MemoryAdapter.__new__(Mem0MemoryAdapter)
    adapter.backend_name = backend
    adapter._client = FakeMem0([[{"id": str(i)}] for i in range(pages)])
    assert adapter.search("tea", "u") == [{"id": "1", "memory": "I like tea", "score": 0.0}]
    assert len(adapter.get_all("u")) == pages
    assert not adapter.delete("someone-elses", "u")
    assert adapter.delete("0", "u")
    assert adapter._client.deleted == ["0"]
