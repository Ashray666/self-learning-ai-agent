# Self-Learning AI Agent with Persistent Memory

A conversational AI agent in Python that dynamically extracts, updates, and retrieves user knowledge across sessions using **Mem0** (`mem0ai`), paired with a disk-persisted TF-IDF vector fallback for zero-cost offline testing.

## Architecture
- **Memory Abstraction Layer (`src/memory_store.py`)**:
  - **`Mem0MemoryAdapter`**: Connects to Mem0 Cloud (`MEM0_API_KEY`) or local Mem0 (`OPENAI_API_KEY`) for semantic memory extraction and updates.
  - **`LocalVectorMemory`**: Disk-backed JSON store with TF-IDF cosine similarity retrieval and Jaccard-based deduplication/update logic when running offline.
- **Agent Orchestrator (`src/agent.py`)**: Retrieves top-k relevant user memories per turn, injects them into the system prompt, updates long-term memory dynamically, and supports an interactive CLI (`/memories`, `/exit`) plus automated cross-session persistence tests (`--test`).

## Quick Start
```bash
# Run automated cross-session persistence test (zero API keys needed)
python src/agent.py --test

# Run interactively in offline local-memory mode
python src/agent.py --user ashray --local

# Enable Mem0 + LLM mode
pip install -r requirements.txt
cp .env.example .env
# Add MEM0_API_KEY and/or OPENAI_API_KEY inside .env, then run:
python src/agent.py --user ashray
```

## Tech Stack
- Python 3, Mem0 (`mem0ai`), OpenAI SDK, TF-IDF Retrieval, JSON Persistence

## Cross-Session Recall Evaluation
Reproduce with:
```bash
python tests/eval_recall.py
```
- Evaluated across **15 cold-start sessions** over 15 persisted user facts: **14/15 (93.3%) top-1 recall** and **15/15 (100%) top-3 recall**.
