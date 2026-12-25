"""The landing page demo (docs/memory.js) must behave like the Python agent."""
import json
from pathlib import Path
import shutil
import subprocess

import pytest

from agent import SelfLearningAgent
from memory_store import fact_slot, tokenize

PORT = Path(__file__).resolve().parent.parent / "docs" / "memory.js"

TURNS = [
    "My name is Meera", "I live in Delhi", "I prefer tea over coffee", "I use VS Code on Linux",
    "My goal is running a half marathon", "I study computer science",
    "Remember that my sister lives in Pune", "Where do I live?", "I live in London.",
    "I now live in Paris!", "Where do I live?", "I prefer coffee over tea", "Which drink do I prefer?",
    "My favourite colour is yellow", "My favorite colour is red", "My name is Ana and I study maths",
    "What are my preferences?", "I\u2019m learning C++ and C#", "Do I know C++?", "what is it?",
    "where do I live", "Where do I live.", "so, what\u2019s my goal", "tell me my goal", "is my goal running",
    "When I work, I like silence", "What I love most is cricket", "Will is my brother and I live with him",
    "The weather is nice", "I like \u091a\u093e\u092f", "\u091a\u093e\u092f?", "I love caf\u00e9s, tea; and rain", "",
]

RUNNER = """
const port = require(process.argv[1]);
const turns = JSON.parse(require("fs").readFileSync(0, "utf8"));
const memory = new port.LocalMemory();
console.log(JSON.stringify(turns.map((text) => {
  const r = port.chat(memory, text, "u");
  return {
    reply: r.reply, event: r.update && r.update.event,
    retrieved: r.retrieved.map((m) => [m.memory, m.score]),
    memories: memory.getAll("u").map((m) => m.memory),
    tokens: port.tokenize(text), slot: port.factSlot(text),
  };
})));
"""


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")
def test_browser_port_matches_python(tmp_path):
    result = subprocess.run(
        ["node", "-e", RUNNER, str(PORT)], input=json.dumps(TURNS), capture_output=True, encoding="utf-8", check=True
    )
    agent = SelfLearningAgent(user_id="u", storage_path=tmp_path / "memories.json", force_local=True)

    for text, js in zip(TURNS, json.loads(result.stdout), strict=True):
        py = agent.chat(text)
        assert js["reply"] == py["reply"], text
        assert js["event"] == (py["memory_update"] or {}).get("event"), text
        assert [m for m, _ in js["retrieved"]] == [m["memory"] for m in py["retrieved_memories"]], text
        assert [s for _, s in js["retrieved"]] == pytest.approx(
            [m["score"] for m in py["retrieved_memories"]], abs=2e-4
        ), text
        assert js["memories"] == [m["memory"] for m in agent.memory.get_all("u")], text
        assert js["tokens"] == tokenize(text), text
        assert js["slot"] == fact_slot(text), text
