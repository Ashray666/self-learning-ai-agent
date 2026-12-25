import pytest

from agent import SelfLearningAgent


@pytest.fixture
def agent(tmp_path):
    return SelfLearningAgent("u", tmp_path / "memories.json", force_local=True)


def test_only_claims_to_remember_what_it_stored(agent):
    result = agent.chat("What is my blood group?")
    assert result["memory_update"] is None
    assert result["reply"] == "I don't have anything stored about that yet."
    result = agent.chat("I prefer tea.")
    assert result["memory_update"]["event"] == "ADDED"
    assert "I'll remember" in result["reply"]


def test_curly_apostrophe_is_recognised(agent):
    assert agent.chat("I\u2019m a vegetarian")["memory_update"]["event"] == "ADDED"


def test_updated_fact_is_recalled(agent):
    agent.chat("I live in Delhi.")
    agent.chat("I live in London.")
    reply = agent.chat("Where do I live?")["reply"]
    assert "London" in reply and "Delhi" not in reply


def test_memory_outage_does_not_end_the_chat(agent):
    class Down:
        def search(self, *args, **kwargs):
            raise ConnectionError

        add = search

    agent.memory = Down()
    result = agent.chat("I prefer tea.")
    assert result["memory_update"] is None
    assert "remember that" not in result["reply"]


@pytest.mark.parametrize("question", [
    "where do I live", "Where do I live", "where do i live.", "so where do I live", "Hey, where do I live",
    "Where I live", "what's my goal", "whats my favorite food", "what is my age", "which editor I use",
    "do I like tea", "am I sure I like tea", "is my goal running", "can you tell me where I live",
    "tell me where I live", "tell me my goal", "please remind me what I like", "do you know where I live",
    "when do I work",
])
def test_question_without_a_question_mark_is_not_saved(agent, question):
    agent.chat("I live in London")
    result = agent.chat(question)
    assert result["memory_update"] is None
    assert [m["memory"] for m in agent.memory.get_all(agent.user_id)] == ["I live in London"]


@pytest.mark.parametrize("fact", [
    "I live in London", "So I live in London", "Remember that my sister lives in Pune", "When I work, I like silence",
    "What I love most is cricket", "Will is my brother and I live with him", "My favorite band is The Who",
    "I like what I do", "Please remember that I like tea",
])
def test_fact_that_looks_like_a_question_is_saved(agent, fact):
    assert agent.chat(fact)["memory_update"]["event"] == "ADDED"


def test_question_after_other_facts_recalls_the_answer(agent):
    for text in ("I live in London", "My favorite food is dosa", "Remember that my sister lives in Pune"):
        agent.chat(text)
    assert agent.chat("where do I live")["reply"] == "Based on what I remember about you: I live in London"
