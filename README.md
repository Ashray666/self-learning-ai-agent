# Self-Learning AI Agent

[![tests](https://github.com/Ashray666/self-learning-ai-agent/actions/workflows/tests.yml/badge.svg)](https://github.com/Ashray666/self-learning-ai-agent/actions/workflows/tests.yml)
[![Live demo](https://img.shields.io/badge/live_demo-open-d98a1c)](https://self-learning-ai-agent-nu.vercel.app)
[![Python 3.10+](https://img.shields.io/badge/python-3.10%2B-d98a1c)](https://www.python.org/downloads/)

A Python agent that remembers what you tell it between sessions, corrects itself when a fact changes, and forgets when you ask. It runs offline with no API key and nothing to install, or with [Mem0](https://github.com/mem0ai/mem0) and an OpenAI model when you want understanding beyond matching words.

**[Try it live](https://self-learning-ai-agent-nu.vercel.app)** · Built by [Ashray Kiran](https://github.com/Ashray666)

[![A block of wax with facts pressed into it. A bronze stylus writes “I live in London”, the wax smooths over “I live in Delhi”, and a ray of light finds the answer to “Where do I live?”](docs/assets/demo.webp)](https://self-learning-ai-agent-nu.vercel.app)

| | |
| --- | --- |
| **Remembers** | Facts are saved to a file and come back in a new session |
| **Corrects itself** | "I live in London" replaces "I live in Delhi" |
| **Forgets** | Delete any memory with one command |
| **Works offline** | Plain Python, no packages and no API key |
| **Tested** | Finds the right memory first for 14 of 15 questions in [its own evaluation](#results) |

## Try it in your browser

The [live demo](https://self-learning-ai-agent-nu.vercel.app) runs the offline memory in your browser, and what you type stays there.

1. Tell it `I live in London`. The wax smooths over Delhi, and London is written in its place.
2. Ask `where do I live`. A ray of light falls on the line that matches, next to its score.
3. Press **Switch it off and on** or reload the page, then ask again. It still knows.

## Run it yourself

You need Python 3.10 or later.

```bash
git clone https://github.com/Ashray666/self-learning-ai-agent
cd self-learning-ai-agent
python src/agent.py --user meera --local
```

Tell it something and quit:

```text
you> I live in Delhi
agent> Got it. I'll remember that for future conversations.
you> /exit
```

Start it again. It still knows, and it takes corrections:

```text
you> Where do I live?
agent> Based on what I remember about you: I live in Delhi
  [recalled 1 memory item(s)]
you> I live in London
agent> Got it. I'll remember that for future conversations.
  [recalled 1 memory item(s)]
you> Where do I live?
agent> Based on what I remember about you: I live in London
  [recalled 1 memory item(s)]
```

| Command | What it does |
| --- | --- |
| `/memories` | Lists everything stored for this user, with IDs |
| `/forget <id>` | Deletes one memory |
| `/exit` | Quits |

`--user` keeps each person's memories separate. `--local` forces offline mode even when API keys are set.

## How it works

```mermaid
flowchart LR
    A[Your message] --> B[Find the 4 most<br/>relevant memories]
    B --> C{Is it a fact?}
    C -- new --> D[Add it]
    C -- changes a known fact --> E[Replace the old value]
    C -- no --> F[Reply]
    D --> F
    E --> F
    F --> G[LLM, given the memories<br/>or the memories themselves]
```

The diagram shows offline mode. With Mem0, every message goes to Mem0, which decides what to keep.

**Saving.** Offline, a message is stored when it contains a phrase such as "I prefer" or "my name is" and isn't a question. Questions are recognised by how they start as well as by a question mark, so "where do I live" is looked up, not saved.

**Correcting.** Some facts have one value at a time: your name, age, home city, or favourite anything. A new value replaces the old one and keeps its ID. Sentences that share at least 80% of their words (Jaccard similarity) are merged.

**Recalling.** Memories are ranked against your message by TF-IDF cosine similarity, written in plain Python. The top four go into the system prompt.

**Storing.** Offline memory is one readable file, `data/memories.json`. Each save writes a temporary file and swaps it in, so a crash can't leave half a file. A file that can't be read is renamed and kept.

## Two modes

| | Offline | With Mem0 |
| --- | --- | --- |
| Needs | Python only | `MEM0_API_KEY`, or `OPENAI_API_KEY` to run Mem0 locally |
| Saves | Matching sentences, word for word | Facts Mem0 extracts from any message |
| Finds | Memories that share words with the question | Memories with a similar meaning |
| Replies | With the memories themselves | Through an OpenAI model, if `OPENAI_API_KEY` is set |

To use Mem0:

```bash
pip install -r requirements.txt
cp .env.example .env      # then add your keys
python src/agent.py --user meera
```

If Mem0 can't start, the agent logs a warning and uses offline memory. If a search or a model call fails mid-chat, the conversation carries on. The model is `gpt-4o-mini` unless you set `LLM_MODEL`.

## Use it in your own code

```python
import sys
sys.path.insert(0, "src")
from agent import SelfLearningAgent

agent = SelfLearningAgent(user_id="meera", force_local=True)
agent.chat("I prefer tea over coffee")

result = agent.chat("Which drink do I prefer?")
result["reply"]               # Based on what I remember about you: I prefer tea over coffee
result["retrieved_memories"]  # [{"id": ..., "memory": "I prefer tea over coffee", "score": ...}]
result["memory_update"]       # None, because a question isn't stored
```

## Results

`tests/eval_recall.py` stores 15 facts, then asks about each one in a brand-new session, offline.

| Right memory ranked | Score |
| --- | --- |
| First | 14 of 15 (93.3%) |
| In the top three | 15 of 15 (100%) |

The miss is "What browser automation tool do I use in my job pipeline?". It ranks the Brave browser first, because that memory shares more words with the question. The set is small and written for this project, so don't compare it with published benchmarks such as LongMemEval.

## Limits of offline mode

- It matches words, not meaning. "What are my preferences?" won't find "I prefer tea".
- It goes by phrases. "I'm not sure" is saved as if it were a fact, and "I moved to London" isn't saved.
- There is no file lock. Two sessions that save at the same instant can lose one change.

## When to use something else

This is a small project for learning how agent memory works, and for running it privately on one machine. For production, look at these:

- [Mem0](https://mem0.ai), which this agent can already use, for a hosted or self-hosted memory layer
- [Zep](https://www.getzep.com), for tracking how facts change over time
- [Letta](https://www.letta.com), for a full agent runtime that edits its own memory
- [Supermemory](https://supermemory.ai), for a hosted memory API with connectors to other apps

## Tests

```bash
pip install pytest
python -m pytest               # unit tests, no API keys needed
python src/agent.py --test     # saves in one session, recalls in another
python tests/eval_recall.py    # the results above; fails if they drop
```

GitHub Actions runs all three on Linux and Windows with Python 3.10 and 3.12. Mem0 is replaced by a stand-in with the same method signatures as `mem0ai` 2.x.

## Project layout

```text
src/agent.py             Chat loop, fact detection, prompt and command line
src/memory_store.py      Offline memory and the Mem0 adapter
tests/                   Unit tests, the recall evaluation, and a check on the browser port
docs/                    Landing page, with a live demo of the offline memory
scripts/                 Builds the landing page's 3D scene in Blender
```

The landing page is hosted on Vercel, which redeploys `docs/` on every push to `main`. It runs a JavaScript port of the offline memory, and `tests/test_js_port.py` fails if the port and the Python disagree. To open it on your computer, run `python -m http.server -d docs` and go to <http://localhost:8000>.

The wax is drawn with WebGL in `docs/wax.js`, with no libraries. The block, the stylus and the shavings were modelled in Blender, which also worked out how light goes through the wax. You only need Blender 5.3 to change them:

```bash
blender --background --python scripts/wax_scene.py
blender --background wax.blend --python scripts/wax_bake.py
```

Fonts on the landing page are Anek Latin and Spline Sans Mono, under the SIL Open Font License (`docs/fonts/LICENSE.txt`).
