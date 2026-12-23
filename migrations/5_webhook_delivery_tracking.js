'use strict';

/** Persist webhook delivery identity and replay claims across process restarts. */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id UUID PRIMARY KEY,
      webhook_id INTEGER NOT NULL,
      event_key TEXT NOT NULL,
      payload JSONB NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'delivered', 'dead')),
      last_error TEXT,
      last_status_code INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (webhook_id, event_key)
    );
    CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_status_updated
      ON webhook_deliveries(status, updated_at);
    ALTER TABLE webhook_dead_letters
      ADD COLUMN IF NOT EXISTS delivery_id UUID,
      ADD COLUMN IF NOT EXISTS replay_claimed_at TIMESTAMPTZ;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_webhook_dead_letters_delivery_id
      ON webhook_dead_letters(delivery_id) WHERE delivery_id IS NOT NULL;
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS idx_webhook_dead_letters_delivery_id;
    ALTER TABLE webhook_dead_letters
      DROP COLUMN IF EXISTS replay_claimed_at,
      DROP COLUMN IF EXISTS delivery_id;
    DROP INDEX IF EXISTS idx_webhook_deliveries_status_updated;
    DROP TABLE IF EXISTS webhook_deliveries;
  `);
};
