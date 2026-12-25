import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))
from agent import SelfLearningAgent  # noqa: E402

TMP_DIR = tempfile.TemporaryDirectory()
TEST_DB = Path(TMP_DIR.name) / "eval_sessions.json"

FACTS_AND_QUERIES = [
    ("My name is Ashray Kiran.", "What is my full name?", "Ashray"),
    ("I study Computer Science at Manipal University Jaipur.", "Which university do I study at?", "Manipal"),
    ("I live in New Delhi during college breaks.", "Which city do I live in during breaks?", "Delhi"),
    ("I prefer C++ and Python for coding interviews.", "What languages do I prefer for coding?", "C++"),
    ("I use Visual Studio Code with MinGW for C development.", "Which editor and toolchain do I use for C?", "MinGW"),
    ("My goal is graduating in July 2027 as a backend engineer.", "When am I graduating and what is my goal?", "2027"),
    ("Remember that my compiler project uses a recursive-descent parser in C11.", "What kind of parser does my compiler use?", "recursive-descent"),
    ("Remember that my database engine uses a B+ Tree with 4KB pages.", "What indexing structure does my database engine use?", "B+ Tree"),
    ("I use Docker Compose and Valkey for my private search engine.", "What caching tool runs with Docker Compose in my search engine?", "Valkey"),
    ("I am practicing dynamic programming and graphs on LeetCode.", "Which algorithm topics am I practicing on LeetCode?", "dynamic programming"),
    ("I prefer regular-fit trousers for daily comfort.", "What fit of trousers do I prefer?", "regular-fit"),
    ("I like swimming and weight training for fitness.", "What workouts do I like for fitness?", "swimming"),
    ("Remember that my brother lives in London.", "Where does my brother live?", "London"),
    ("I use Brave browser on my Lenovo laptop.", "Which browser do I use on my laptop?", "Brave"),
    ("I work on automated job pipelines using Python and Playwright.", "What browser automation tool do I use in my job pipeline?", "Playwright"),
]

# Session 1: Store all 15 facts
s1 = SelfLearningAgent(user_id="eval_user", storage_path=TEST_DB, force_local=True)
for fact, _, _ in FACTS_AND_QUERIES:
    s1.chat(fact)
stored = len(s1.memory.get_all("eval_user"))

# Sessions 2..16: Brand-new cold session per question
top1_hits = 0
top3_hits = 0
for _, question, expected in FACTS_AND_QUERIES:
    fresh = SelfLearningAgent(user_id="eval_user", storage_path=TEST_DB, force_local=True)
    res = fresh.chat(question, top_k=3)
    mems = [m["memory"].lower() for m in res["retrieved_memories"]]
    if mems and expected.lower() in mems[0]:
        top1_hits += 1
    if any(expected.lower() in m for m in mems):
        top3_hits += 1

TMP_DIR.cleanup()
total = len(FACTS_AND_QUERIES)
print(f"=== AI AGENT CROSS-SESSION RECALL: {top1_hits}/{total} top-1 | {top3_hits}/{total} top-3 ({stored} memories persisted) ===")

# Fail CI if retrieval drops below the results published in the README
if top1_hits < 14 or top3_hits < 15:
    raise SystemExit(1)
