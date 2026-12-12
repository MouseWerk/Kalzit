-- The first-use notice of the AI functions on the graph canvas (board Graph088, frame 21): once
-- per user and provider for everything those functions send, and again, naming what is new, when
-- their scope grows. `scope` is the highest scope acknowledged (`ai::graph::NOTICE_SCOPE`).
CREATE TABLE ai_graph_notice_acks (
    user_id          TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider_id      TEXT NOT NULL REFERENCES ai_providers (id) ON DELETE CASCADE,
    scope            BIGINT NOT NULL,
    acknowledged_at  BIGINT NOT NULL,
    PRIMARY KEY (user_id, provider_id)
);
