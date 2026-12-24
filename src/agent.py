from __future__ import annotations

import argparse
import os
from pathlib import Path
import re
from typing import Any

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

from memory_store import create_memory_store

FACT_PATTERNS = re.compile(
    r"\b(my name is|i am|i'm|i prefer|i like|i love|i use|i work|i study|i live|remember that|my goal)\b",
    re.I,
)


class SelfLearningAgent:
    """Conversational AI agent that dynamically extracts, updates, and retrieves user memories."""

    def __init__(
        self,
        user_id: str = "default_user",
        storage_path: str | Path = "data/memories.json",
        force_local: bool = False,
    ) -> None:
        self.user_id = user_id
        self.force_local = force_local
        self.memory, self.memory_backend = create_memory_store(storage_path, force_local=force_local)
        self.history: list[dict[str, str]] = []

    def _should_store(self, text: str) -> bool:
        stripped = text.strip()
        if not stripped or stripped.endswith("?"):
            return False
        return bool(FACT_PATTERNS.search(stripped))

    def _build_system_prompt(self, memories: list[dict[str, Any]]) -> str:
        base = (
            "You are a helpful AI assistant with long-term memory. "
            "Use the retrieved user facts accurately without inventing details."
        )
        if not memories:
            return base
        bullet_lines = "\n".join(f"- {m['memory']}" for m in memories)
        return f"{base}\n\nRelevant memories for user '{self.user_id}':\n{bullet_lines}"

    def _call_llm(self, system_prompt: str, user_message: str, memories: list[dict[str, Any]]) -> str:
        api_key = os.getenv("OPENAI_API_KEY")
        if api_key and not self.force_local:
            try:
                from openai import OpenAI

                client = OpenAI(api_key=api_key)
                model = os.getenv("LLM_MODEL", "gpt-4o-mini")
                messages = [{"role": "system", "content": system_prompt}]
                messages.extend(self.history[-6:])
                messages.append({"role": "user", "content": user_message})
                resp = client.chat.completions.create(model=model, messages=messages, temperature=0.3)
                return resp.choices[0].message.content or ""
            except Exception as exc:
                return f"[LLM fallback due to {type(exc).__name__}] Retrieved {len(memories)} memory item(s)."

        if memories:
            top = "; ".join(m["memory"] for m in memories[:3])
            return f"Based on what I remember about you: {top}"
        return "Got it. I have noted that for future conversations."

    def chat(self, user_message: str, top_k: int = 4) -> dict[str, Any]:
        retrieved = self.memory.search(user_message, user_id=self.user_id, limit=top_k)
        system_prompt = self._build_system_prompt(retrieved)
        reply = self._call_llm(system_prompt, user_message, retrieved)

        stored_event = None
        if self.memory_backend.startswith("mem0") or self._should_store(user_message):
            stored_event = self.memory.add(user_message, user_id=self.user_id)

        self.history.append({"role": "user", "content": user_message})
        self.history.append({"role": "assistant", "content": reply})

        return {
            "reply": reply,
            "retrieved_memories": retrieved,
            "memory_update": stored_event,
        }


def run_self_test() -> int:
    test_file = Path("data/test_memory_verify.json")
    if test_file.exists():
        test_file.unlink()

    print("Running persistent memory & cross-session recall tests...")

    # Session 1: Teach facts and verify deduplication
    agent_s1 = SelfLearningAgent(user_id="ashray_test", storage_path=test_file, force_local=True)
    agent_s1.chat("My name is Ashray and I study Computer Science.")
    agent_s1.chat("I prefer coding in C++ and Python for backend systems.")
    agent_s1.chat("I am preparing for 2027 software engineering roles.")
    dup_res = agent_s1.chat("I prefer coding in C++ and Python for backend systems.")

    all_s1 = agent_s1.memory.get_all("ashray_test")
    if len(all_s1) != 3:
        print(f"[FAIL] Expected 3 deduplicated memories, found {len(all_s1)}")
        return 1
    if not dup_res["memory_update"] or dup_res["memory_update"].get("event") != "UPDATED":
        print("[FAIL] Expected duplicate fact to trigger UPDATED event.")
        return 1

    # Session 2: Fresh instance reading strictly from disk
    agent_s2 = SelfLearningAgent(user_id="ashray_test", storage_path=test_file, force_local=True)
    res_lang = agent_s2.chat("What programming languages do I prefer?")
    if not res_lang["retrieved_memories"] or "C++" not in res_lang["retrieved_memories"][0]["memory"]:
        print(f"[FAIL] Failed to recall language preference: {res_lang['retrieved_memories']}")
        return 1

    res_role = agent_s2.chat("What roles am I preparing for?")
    if not res_role["retrieved_memories"] or "2027" not in res_role["retrieved_memories"][0]["memory"]:
        print(f"[FAIL] Failed to recall target roles: {res_role['retrieved_memories']}")
        return 1

    if test_file.exists():
        test_file.unlink()

    print(
        f"  Session 1 stored {len(all_s1)} unique memories (deduplication verified).\n"
        f"  Session 2 cold-start recall top hit: \"{res_lang['retrieved_memories'][0]['memory']}\" "
        f"(score={res_lang['retrieved_memories'][0]['score']})\n"
        "[OK] All persistent memory & retrieval tests passed."
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Self-learning AI agent with persistent memory.")
    parser.add_argument("--user", default="default_user", help="User namespace for memory isolation.")
    parser.add_argument("--local", action="store_true", help="Force offline local TF-IDF memory store.")
    parser.add_argument("--test", action="store_true", help="Run automated cross-session persistence test.")
    args = parser.parse_args()

    if args.test:
        return run_self_test()

    agent = SelfLearningAgent(user_id=args.user, force_local=args.local)
    print(f"Self-Learning AI Agent started (user={args.user}, memory={agent.memory_backend}).")
    print("Commands: /memories (list stored facts), /exit (quit)\n")

    while True:
        try:
            user_input = input("you> ").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if not user_input:
            continue
        if user_input.lower() in {"/exit", "/quit", "exit", "quit"}:
            break
        if user_input.lower() == "/memories":
            items = agent.memory.get_all(args.user)
            print(f"Stored memories ({len(items)}):")
            for item in items:
                print(f"  - [{item.get('id', '?')}] {item.get('memory', '')}")
            continue

        result = agent.chat(user_input)
        print(f"agent> {result['reply']}")
        if result["retrieved_memories"]:
            print(f"  [recalled {len(result['retrieved_memories'])} memory item(s)]")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
