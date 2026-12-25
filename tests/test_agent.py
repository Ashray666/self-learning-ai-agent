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
