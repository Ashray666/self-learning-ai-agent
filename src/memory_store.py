from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import re
from typing import Any
import uuid


TOKEN_RE = re.compile(r"[a-z0-9\+\#]+")
STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "for", "from", "i", "in", "is",
    "it", "me", "my", "of", "on", "or", "that", "the", "to", "what", "with", "do",
}


def tokenize(text: str) -> list[str]:
    return [t for t in TOKEN_RE.findall(text.lower()) if t not in STOPWORDS]


class LocalVectorMemory:
    """Disk-persisted TF-IDF memory store for zero-dependency offline execution."""

    def __init__(self, storage_path: str | Path = "data/memories.json") -> None:
        self.path = Path(storage_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._records: list[dict[str, Any]] = self._load()

    def _load(self) -> list[dict[str, Any]]:
        if not self.path.exists() or self.path.stat().st_size == 0:
            return []
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except json.JSONDecodeError:
            return []

    def _save(self) -> None:
        self.path.write_text(json.dumps(self._records, indent=2), encoding="utf-8")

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

        # Deduplicate / update in-place if a near-identical memory already exists
        for rec in self._records:
            if rec.get("user_id") != user_id:
                continue
            if self._jaccard(new_tokens, tokenize(rec.get("memory", ""))) >= 0.80:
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
        user_recs = [r for r in self._records if r.get("user_id") == user_id]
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
        return [r for r in self._records if r.get("user_id") == user_id]

    def delete(self, memory_id: str, user_id: str) -> bool:
        before = len(self._records)
        self._records = [
            r for r in self._records if not (r.get("id") == memory_id and r.get("user_id") == user_id)
        ]
        if len(self._records) != before:
            self._save()
            return True
        return False


class Mem0MemoryAdapter:
    """Wrapper around Mem0 Cloud (MemoryClient) or Mem0 local (Memory)."""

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
        raw = self._client.search(query=query, user_id=user_id, limit=limit)
        items = raw.get("results", []) if isinstance(raw, dict) else (raw or [])
        normalized = []
        for item in items:
            if isinstance(item, dict):
                normalized.append(
                    {
                        "id": str(item.get("id", "")),
                        "memory": str(item.get("memory", item.get("text", ""))),
                        "score": float(item.get("score", 0.0)),
                    }
                )
        return normalized

    def get_all(self, user_id: str) -> list[dict[str, Any]]:
        raw = self._client.get_all(user_id=user_id)
        return raw.get("results", []) if isinstance(raw, dict) else (raw or [])


def create_memory_store(
    storage_path: str | Path = "data/memories.json", force_local: bool = False
) -> tuple[Any, str]:
    if not force_local and (os.getenv("MEM0_API_KEY") or os.getenv("OPENAI_API_KEY")):
        try:
            adapter = Mem0MemoryAdapter()
            return adapter, adapter.backend_name
        except Exception:
            pass
    return LocalVectorMemory(storage_path), "local-tfidf"
