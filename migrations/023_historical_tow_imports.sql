CREATE TABLE historicalTowImports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sourceType TEXT NOT NULL CHECK (sourceType IN ('text', 'pdf')),
  sourceName TEXT NOT NULL DEFAULT '',
  sourceText TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL,
  parserWarnings TEXT NOT NULL DEFAULT '[]',
  createdBy INTEGER REFERENCES users(id) ON DELETE SET NULL,
  createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_historical_tow_imports_created
  ON historicalTowImports(createdAt DESC, id DESC);
