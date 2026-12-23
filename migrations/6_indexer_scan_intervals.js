'use strict';

/** Record ledger ranges completely scanned by the contract event indexer. */
exports.up = (pgm) => {
  pgm.createTable('indexer_scan_intervals', {
    id: 'id',
    contract_id: { type: 'text', notNull: true },
    start_ledger: { type: 'bigint', notNull: true },
    end_ledger: { type: 'bigint', notNull: true },
    completed_at: { type: 'timestamptz', notNull: true, default: pgm.func('NOW()') },
  });
  pgm.addConstraint('indexer_scan_intervals', 'indexer_scan_intervals_bounds_check',
    'CHECK (start_ledger > 0 AND end_ledger >= start_ledger)');
  pgm.addConstraint('indexer_scan_intervals', 'indexer_scan_intervals_identity_key',
    'UNIQUE (contract_id, start_ledger, end_ledger)');
  pgm.createIndex('indexer_scan_intervals', ['contract_id', 'start_ledger', 'end_ledger'], {
    name: 'idx_indexer_scan_intervals_window',
  });
};

exports.down = (pgm) => {
  pgm.dropTable('indexer_scan_intervals');
};
