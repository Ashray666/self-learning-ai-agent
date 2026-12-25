/*
 * Browser port of the offline memory in src/memory_store.py and src/agent.py.
 * The demo on the landing page runs this, so what visitors see is what the
 * Python agent does. tests/test_js_port.py checks that the two still agree.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.AgentMemory = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const STOPWORDS = new Set(
    "a an and are as at be for from i in is it me my of on or that the to what with do".split(" ")
  );

  const VALUE = "(?:(?!\\b(?:and|but|or|during|when|while)\\b)[^,;])+";
  const SINGLE_VALUE_PATTERNS = [
    new RegExp(`^my (?<slot>name|age|favou?rite [\\p{L}\\p{N}_ ]+?) is ${VALUE}$`, "iu"),
    new RegExp(`^i (?:now )?(?<slot>live) in ${VALUE}$`, "iu"),
  ];

  const FACT_PATTERNS =
    /\b(my name is|i am|i'm|i prefer|i like|i love|i use|i work|i study|i live|remember that|my goal|my age|my favou?rite)\b/i;

  // People often leave the question mark out, and "where do I live" contains "I live".
  const WH = "(?:what|where|who|whom|whose|which|why|how)";
  const AUX = "(?:do|does|did|is|are|am|was|were|can|could|will|would|should|have|has|had)";
  const QUESTION_PATTERN = new RegExp(
    "^(?:(?:hey|hi|hello|ok|okay|so|and|but|now|well|also|then|please)\\b[\\s,]*)*(?:" +
      `(?!what i\\b.*\\bis\\b)${WH}(?:'?s|'?re)?\\b` +
      `|when(?:'?s|\\s+${AUX})\\b` +
      `|${AUX}\\s+(?:i|you|we|he|she|it|they|my|your|our|his|her|their|the|this|that|there)\\b` +
      `|(?:tell|remind|show) me\\s+(?:${WH}|when|if|whether|about|all|my)\\b)`,
    "i"
  );

  function tokenize(text) {
    const spaced = text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}+#]/gu, " ");
    return spaced.split(/\s+/).filter((t) => t && !STOPWORDS.has(t));
  }

  function factSlot(text) {
    const statement = text.trim().replace(/[.!]+$/, "");
    for (const pattern of SINGLE_VALUE_PATTERNS) {
      const match = pattern.exec(statement);
      if (match) return match.groups.slot.toLowerCase().replace("favourite", "favorite");
    }
    return null;
  }

  function jaccard(a, b) {
    const setA = new Set(a), setB = new Set(b);
    if (!setA.size || !setB.size) return 0;
    let shared = 0;
    for (const t of setA) if (setB.has(t)) shared++;
    return shared / (setA.size + setB.size - shared);
  }

  function shouldStore(text) {
    const stripped = text.trim().replaceAll("\u2019", "'");
    return Boolean(stripped) && !stripped.endsWith("?") && !QUESTION_PATTERN.test(stripped) && FACT_PATTERNS.test(stripped);
  }

  const now = () => new Date().toISOString().slice(0, 19) + "+00:00";

  function newId() {
    let id = "";
    while (id.length < 12) id += Math.floor(Math.random() * 16).toString(16);
    return id;
  }

  class LocalMemory {
    /** `storage` needs load() -> array and save(array). Without one, memory lasts as long as the object. */
    constructor(storage) {
      this.storage = storage || null;
      this.records = (storage && storage.load()) || [];
    }

    save() {
      if (this.storage) this.storage.save(this.records);
    }

    getAll(userId) {
      return this.records.filter((r) => r.user_id === userId);
    }

    add(text, userId) {
      const clean = text.trim();
      const tokens = tokenize(clean);
      const slot = factSlot(clean);
      for (const rec of this.getAll(userId)) {
        const sameSlot = slot !== null && factSlot(rec.memory) === slot;
        if (sameSlot || jaccard(tokens, tokenize(rec.memory)) >= 0.8) {
          const previous = rec.memory;
          rec.memory = clean;
          rec.updated_at = now();
          this.save();
          return { event: "UPDATED", record: rec, previous };
        }
      }
      const at = now();
      const record = { id: newId(), user_id: userId, memory: clean, created_at: at, updated_at: at, metadata: {} };
      this.records.push(record);
      this.save();
      return { event: "ADDED", record };
    }

    search(query, userId, limit = 5) {
      const recs = this.getAll(userId);
      if (!recs.length) return [];
      const qTokens = tokenize(query);
      if (!qTokens.length) return recs.slice(-limit).map((r) => ({ id: r.id, memory: r.memory, score: 0 }));

      const docs = recs.map((r) => tokenize(r.memory));
      const df = new Map();
      for (const doc of docs) for (const t of new Set(doc)) df.set(t, (df.get(t) || 0) + 1);

      const vector = (tokens) => {
        const counts = new Map();
        for (const t of tokens) counts.set(t, (counts.get(t) || 0) + 1);
        const vec = new Map();
        for (const [t, n] of counts) {
          vec.set(t, (n / Math.max(tokens.length, 1)) * (Math.log((docs.length + 1) / ((df.get(t) || 0) + 1)) + 1));
        }
        return vec;
      };
      const norm = (vec) => Math.sqrt([...vec.values()].reduce((sum, v) => sum + v * v, 0)) || 1;

      const q = vector(qTokens);
      const qNorm = norm(q);
      return recs
        .map((rec, i) => {
          const d = vector(docs[i]);
          let dot = 0;
          for (const [t, v] of q) dot += v * (d.get(t) || 0);
          return { id: rec.id, memory: rec.memory, score: Math.round((dot / (qNorm * norm(d))) * 1e4) / 1e4 };
        })
        .filter((hit) => hit.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
    }

    delete(id, userId) {
      const before = this.records.length;
      this.records = this.records.filter((r) => !(r.id === id && r.user_id === userId));
      if (this.records.length === before) return false;
      this.save();
      return true;
    }
  }

  /** One turn of SelfLearningAgent.chat() in offline mode. */
  function chat(memory, text, userId, topK = 4) {
    const retrieved = memory.search(text, userId, topK);
    const update = shouldStore(text) ? memory.add(text, userId) : null;
    let reply = "I don't have anything stored about that yet.";
    if (update) reply = "Got it. I'll remember that for future conversations.";
    else if (retrieved.length) {
      reply = "Based on what I remember about you: " + retrieved.slice(0, 3).map((m) => m.memory).join("; ");
    }
    return { reply, retrieved, update };
  }

  return { LocalMemory, chat, tokenize, factSlot, shouldStore };
});
