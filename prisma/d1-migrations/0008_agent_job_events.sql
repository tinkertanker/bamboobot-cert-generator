-- Funnel analytics for external-agent jobs; coarse kinds only, never
-- recipient data. Rows outlive their CertificateJob (plain text columns),
-- so no foreign key on jobId/keyId: retention is time-based, not cascade.
CREATE TABLE AgentJobEvent (
  id TEXT PRIMARY KEY NOT NULL,
  ownerId TEXT NOT NULL REFERENCES User(id) ON DELETE CASCADE,
  keyId TEXT,
  jobId TEXT,
  kind TEXT NOT NULL,
  category TEXT,
  createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX AgentJobEvent_createdAt_idx ON AgentJobEvent(createdAt);
CREATE INDEX AgentJobEvent_ownerId_createdAt_idx ON AgentJobEvent(ownerId,createdAt);
