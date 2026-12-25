from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
import json
import logging
import math
import os
from pathlib import Path
import re
from typing import Any
import unicodedata
import uuid

logger = logging.getLogger(__name__)

DEFAULT_STORAGE_PATH = Path(__file__).resolve().parent.parent / "data" / "memories.json"
STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "for", "from", "i", "in", "is",
    "it", "me", "my", "of", "on", "or", "that", "the", "to", "what", "with", "do",
}


# Facts a user has only one of. Both statements must match in full, so compound
# sentences ("My name is Ana and I study maths") are never replaced.
_VALUE = r"(?:(?!\b(?:and|but|or|during|when|while)\b)[^,;])+"
SINGLE_VALUE_PATTERNS = (
    re.compile(rf"my (?P<slot>name|age|favou?rite [\w ]+?) is {_VALUE}", re.I),
    re.compile(rf"i (?:now )?(?P<slot>live) in {_VALUE}", re.I),
)


def tokenize(text: str) -> list[str]:
    """Split text into lowercase terms in any script, keeping '+' and '#' (C++, C#)."""
    normalized = unicodedata.normalize("NFKC", text).lower()
    # Combining marks (category M) are part of the word in scripts such as Devanagari.
    spaced = "".join(ch if ch in "+#" or unicodedata.category(ch)[0] in "LMN" else " " for ch in normalized)
    return [t for t in spaced.split() if t not in STOPWORDS]


def fact_slot(text: str) -> str | None:
    """Return the attribute a simple single-value statement sets, e.g. 'live' or 'name'."""
    statement = text.strip().rstrip(".!")
    for pattern in SINGLE_VALUE_PATTERNS:
        match = pattern.fullmatch(statement)
        if match:
            return match["slot"].lower().replace("favourite", "favorite")
    return None


class LocalVectorMemory:
    """Disk-persisted TF-IDF memory store for zero-dependency offline execution."""

    def __init__(self, storage_path: str | Path = DEFAULT_STORAGE_PATH) -> None:
        self.path = Path(storage_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._records: list[dict[str, Any]] = self._load()

    def _load(self) -> list[dict[str, Any]]:
        if not self.path.exists() or self.path.stat().st_size == 0:
            return []
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            if isinstance(data, list):
                return data
        except ValueError:  # invalid JSON or invalid UTF-8
            pass
        # Keep the unreadable file: the next save would otherwise destroy it.
        backup = self.path.with_name(f"{self.path.name}.{uuid.uuid4().hex[:8]}.corrupt")
        os.replace(self.path, backup)
        logger.warning("Memory file %s was unreadable; moved it to %s", self.path, backup)
        return []

    def _save(self) -> None:
        """Write to a temporary file, then swap it in, so a crash cannot truncate the store."""
        tmp = self.path.with_name(f"{self.path.name}.{uuid.uuid4().hex[:8]}.tmp")
        try:
            tmp.write_text(json.dumps(self._records, indent=2, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, self.path)
        finally:
            tmp.unlink(missing_ok=True)

    @staticmethod
    def _jaccard(tokens_a: list[str], tokens_b: list[str]) -> float:
        set_a, set_b = set(tokens_a), set(tokens_b)
        if not set_a or not set_b:
            return 0.0
        return len(set_a & set_b) / len(set_a | set_b)

    def add(self, text: str, user_id: str, metadata: dict[str, Any] | None = None) -> dict[str, Any]:
        clean = text.strip()
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        new_tokens = tokenize(clean)
        new_slot = fact_slot(clean)
        self._records = self._load()  # pick up changes made by other sessions

        # Update in place if this restates a memory or gives a new value for the same attribute
        for rec in self._records:
            if rec.get("user_id") != user_id:
                continue
            old_text = rec.get("memory", "")
            same_slot = new_slot is not None and fact_slot(old_text) == new_slot
            if same_slot or self._jaccard(new_tokens, tokenize(old_text)) >= 0.80:
                rec["memory"] = clean
                rec["updated_at"] = now
                if metadata:
                    rec.setdefault("metadata", {}).update(metadata)
                self._save()
                return {"event": "UPDATED", "record": rec}

        record = {
            "id": uuid.uuid4().hex[:12],
            "user_id": user_id,
            "memory": clean,
            "created_at": now,
            "updated_at": now,
            "metadata": metadata or {},
        }
        self._records.append(record)
        self._save()
        return {"event": "ADDED", "record": record}

    def search(self, query: str, user_id: str, limit: int = 5) -> list[dict[str, Any]]:
        user_recs = self.get_all(user_id)
        if not user_recs:
            return []

        q_tokens = tokenize(query)
        if not q_tokens:
            return [{"memory": r["memory"], "score": 0.0, "id": r["id"]} for r in user_recs[-limit:]]

        doc_tokens = [tokenize(r.get("memory", "")) for r in user_recs]
        n_docs = len(doc_tokens)
        df: Counter[str] = Counter()
        for tokens in doc_tokens:
            for term in set(tokens):
                df[term] += 1

        def tfidf_vec(tokens: list[str]) -> dict[str, float]:
            tf = Counter(tokens)
            vec: dict[str, float] = {}
            for term, freq in tf.items():
                idf = math.log((n_docs + 1) / (df.get(term, 0) + 1)) + 1.0
                vec[term] = (freq / max(len(tokens), 1)) * idf
            return vec

        q_vec = tfidf_vec(q_tokens)
        q_norm = math.sqrt(sum(v * v for v in q_vec.values())) or 1.0

        scored = []
        for rec, tokens in zip(user_recs, doc_tokens):
            d_vec = tfidf_vec(tokens)
            d_norm = math.sqrt(sum(v * v for v in d_vec.values())) or 1.0
            dot = sum(q_vec[t] * d_vec.get(t, 0.0) for t in q_vec)
            score = dot / (q_norm * d_norm)
            if score > 0.0:
                scored.append({"id": rec["id"], "memory": rec["memory"], "score": round(score, 4)})

        scored.sort(key=lambda item: item["score"], reverse=True)
        return scored[:limit]

    def get_all(self, user_id: str) -> list[dict[str, Any]]:
        self._records = self._load()
        return [r for r in self._records if r.get("user_id") == user_id]

    def delete(self, memory_id: str, user_id: str) -> bool:
        self._records = self._load()
        before = len(self._records)
        self._records = [
            r for r in self._records if not (r.get("id") == memory_id and r.get("user_id") == user_id)
        ]
        if len(self._records) != before:
            self._save()
            return True
        return False


class Mem0MemoryAdapter:
    """Wrapper around Mem0 Cloud (MemoryClient) or Mem0 local (Memory), for mem0ai 2.x."""

    PAGE_SIZE = 100
    LOCAL_LIST_LIMIT = 1000

    def __init__(self) -> None:
        self.backend_name = "mem0"
        if os.getenv("MEM0_API_KEY"):
            from mem0 import MemoryClient
            self._client = MemoryClient(api_key=os.environ["MEM0_API_KEY"])
            self.backend_name = "mem0-cloud"
        else:
            from mem0 import Memory
            self._client = Memory()
            self.backend_name = "mem0-local"

    def add(self, text: str, user_id: str, metadata: dict[str, Any] | None = None) -> dict[str, Any]:
        messages = [{"role": "user", "content": text}]
        result = self._client.add(messages, user_id=user_id, metadata=metadata or {})
        return {"event": "SYNCED", "raw": result}

    def search(self, query: str, user_id: str, limit: int = 5) -> list[dict[str, Any]]:
        raw = self._client.search(query=query, filters={"user_id": user_id}, top_k=limit)
        items = raw.get("results", []) if isinstance(raw, dict) else (raw or [])
        normalized = []
        for item in items:
            if isinstance(item, dict):
                normalized.append(
                    {
                        "id": str(item.get("id", "")),
                        "memory": str(item.get("memory", item.get("text", ""))),
                        "score": float(item.get("score") or 0.0),
                    }
                )
        return normalized

    def get_all(self, user_id: str) -> list[dict[str, Any]]:
        filters = {"user_id": user_id}
        if self.backend_name == "mem0-local":
            return self._client.get_all(filters=filters, top_k=self.LOCAL_LIST_LIMIT).get("results", [])

        items: list[dict[str, Any]] = []
        page = 1
        while True:
            raw = self._client.get_all(filters=filters, page=page, page_size=self.PAGE_SIZE)
            items.extend(raw.get("results", []))
            if not raw.get("next"):
                return items
            page += 1

    def delete(self, memory_id: str, user_id: str) -> bool:
        # Mem0 deletes by ID alone, so check ownership to keep users isolated.
        if not any(str(item.get("id")) == memory_id for item in self.get_all(user_id)):
            return False
        self._client.delete(memory_id)
        return True


def create_memory_store(
    storage_path: str | Path = DEFAULT_STORAGE_PATH, force_local: bool = False
) -> tuple[Any, str]:
    if not force_local and (os.getenv("MEM0_API_KEY") or os.getenv("OPENAI_API_KEY")):
        try:
            adapter = Mem0MemoryAdapter()
            return adapter, adapter.backend_name
        except Exception as exc:
            logger.warning("Mem0 is unavailable (%s: %s); using local memory instead", type(exc).__name__, exc)
    return LocalVectorMemory(storage_path), "local-tfidf"
