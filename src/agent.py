from __future__ import annotations

import argparse
import logging
import os
from pathlib import Path
import re
import sys
import tempfile
from typing import Any

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

from memory_store import DEFAULT_STORAGE_PATH, create_memory_store

logger = logging.getLogger(__name__)

FACT_PATTERNS = re.compile(
    r"\b(my name is|i am|i'm|i prefer|i like|i love|i use|i work|i study|i live|remember that|my goal|my age|my favou?rite)\b",
    re.I,
)

# People often leave the question mark out, and "where do I live" contains "I live".
_WH = r"(?:what|where|who|whom|whose|which|why|how)"
_AUX = r"(?:do|does|did|is|are|am|was|were|can|could|will|would|should|have|has|had)"
QUESTION_PATTERN = re.compile(
    r"(?:(?:hey|hi|hello|ok|okay|so|and|but|now|well|also|then|please)\b[\s,]*)*(?:"
    rf"(?!what i\b.*\bis\b){_WH}(?:'?s|'?re)?\b"  # "what's my goal", but not "what I love is cricket"
    rf"|when(?:'?s|\s+{_AUX})\b"  # "when do I work", but not "when I work, I like silence"
    rf"|{_AUX}\s+(?:i|you|we|he|she|it|they|my|your|our|his|her|their|the|this|that|there)\b"
    rf"|(?:tell|remind|show) me\s+(?:{_WH}|when|if|whether|about|all|my)\b)",
    re.I,
)


class SelfLearningAgent:
    """Conversational AI agent that dynamically extracts, updates, and retrieves user memories."""

    def __init__(
        self,
        user_id: str = "default_user",
        storage_path: str | Path = DEFAULT_STORAGE_PATH,
        force_local: bool = False,
    ) -> None:
        self.user_id = user_id
        self.force_local = force_local
        self.memory, self.memory_backend = create_memory_store(storage_path, force_local=force_local)
        self.history: list[dict[str, str]] = []

    def _should_store(self, text: str) -> bool:
        stripped = text.strip().replace("\u2019", "'")  # phones type a curly apostrophe
        if not stripped or stripped.endswith("?") or QUESTION_PATTERN.match(stripped):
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

    @staticmethod
    def _offline_reply(memories: list[dict[str, Any]], stored: bool) -> str:
        if stored:
            return "Got it. I'll remember that for future conversations."
        if memories:
            top = "; ".join(m["memory"] for m in memories[:3])
            return f"Based on what I remember about you: {top}"
        return "I don't have anything stored about that yet."

    def _call_llm(
        self, system_prompt: str, user_message: str, memories: list[dict[str, Any]], stored: bool
    ) -> str:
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
                logger.warning("LLM call failed (%s: %s); replying from memory only", type(exc).__name__, exc)

        return self._offline_reply(memories, stored)

    def chat(self, user_message: str, top_k: int = 4) -> dict[str, Any]:
        # A memory outage should degrade the reply, not end the conversation.
        retrieved: list[dict[str, Any]] = []
        try:
            retrieved = self.memory.search(user_message, user_id=self.user_id, limit=top_k)
        except Exception as exc:
            logger.warning("Memory search failed (%s: %s)", type(exc).__name__, exc)

        stored_event = None
        is_fact = self._should_store(user_message)
        if self.memory_backend.startswith("mem0") or is_fact:
            try:
                stored_event = self.memory.add(user_message, user_id=self.user_id)
            except Exception as exc:
                logger.warning("Saving to memory failed (%s: %s)", type(exc).__name__, exc)

        system_prompt = self._build_system_prompt(retrieved)
        reply = self._call_llm(system_prompt, user_message, retrieved, stored=is_fact and stored_event is not None)

        self.history.append({"role": "user", "content": user_message})
        self.history.append({"role": "assistant", "content": reply})

        return {
            "reply": reply,
            "retrieved_memories": retrieved,
            "memory_update": stored_event,
        }


def run_self_test() -> int:
    with tempfile.TemporaryDirectory() as tmp:
        return _run_self_test(Path(tmp) / "memories.json")


def _run_self_test(test_file: Path) -> int:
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

    print(
        f"  Session 1 stored {len(all_s1)} unique memories (deduplication verified).\n"
        f"  Session 2 cold-start recall top hit: \"{res_lang['retrieved_memories'][0]['memory']}\" "
        f"(score={res_lang['retrieved_memories'][0]['score']})\n"
        "[OK] All persistent memory & retrieval tests passed."
    )
    return 0


def main() -> int:
    logging.basicConfig(level=logging.WARNING, format="[%(levelname)s] %(message)s")
    # Windows consoles may use a legacy code page that cannot print every memory.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")

    parser = argparse.ArgumentParser(description="Self-learning AI agent with persistent memory.")
    parser.add_argument("--user", default="default_user", help="User namespace for memory isolation.")
    parser.add_argument("--local", action="store_true", help="Force offline local TF-IDF memory store.")
    parser.add_argument("--test", action="store_true", help="Run automated cross-session persistence test.")
    args = parser.parse_args()

    if args.test:
        return run_self_test()

    agent = SelfLearningAgent(user_id=args.user, force_local=args.local)
    print(f"Self-Learning AI Agent started (user={args.user}, memory={agent.memory_backend}).")
    print("Commands: /memories (list stored facts), /forget <id> (delete one), /exit (quit)\n")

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
        if user_input.lower().split()[0] == "/forget":
            memory_id = user_input[len("/forget"):].strip()
            if not memory_id:
                print("Usage: /forget <id> (see /memories for IDs)")
            elif agent.memory.delete(memory_id, args.user):
                print(f"Forgot memory {memory_id}.")
            else:
                print(f"No memory with ID {memory_id}.")
            continue

        result = agent.chat(user_input)
        print(f"agent> {result['reply']}")
        if result["retrieved_memories"]:
            print(f"  [recalled {len(result['retrieved_memories'])} memory item(s)]")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
