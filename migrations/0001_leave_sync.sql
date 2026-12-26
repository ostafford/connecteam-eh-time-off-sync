-- One row per create sent to EH, or about to be, written before the call
-- (ADR-0011). Its primary key is what stops a second create. It keeps what was
-- sent and to whom, so a later change in either system can't redirect it.
CREATE TABLE claims (
  request_id TEXT NOT NULL,
  round INTEGER NOT NULL CHECK (round >= 1),
  connecteam_user_id INTEGER NOT NULL,
  eh_employee_id INTEGER NOT NULL,
  policy_type_id TEXT NOT NULL,
  leave_category_id INTEGER NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  timezone TEXT NOT NULL,
  hours REAL NOT NULL CHECK (hours > 0),
  claimed_at TEXT NOT NULL,
  -- Null until EH answers or recovery finds the record.
  eh_record_id INTEGER UNIQUE,
  -- Why a person must look, such as 'refused' or 'not_found'. See src/claims.ts.
  flag TEXT,
  flagged_at TEXT,
  -- EH's HTTP status when it refused.
  eh_status INTEGER,
  PRIMARY KEY (request_id, round)
) STRICT;

-- Claims whose outcome isn't known: what recovery looks for on every poll.
CREATE INDEX claims_open ON claims (claimed_at) WHERE eh_record_id IS NULL AND flag IS NULL;

-- Synced leave: the latest Round of each request that has an EH leave record.
CREATE VIEW synced_leave AS
SELECT * FROM claims
WHERE round = (
  SELECT MAX(latest.round) FROM claims AS latest
  WHERE latest.request_id = claims.request_id AND latest.eh_record_id IS NOT NULL
);

-- Approved requests that can't be sent, with the current reason. A record for
-- people and alerts (#7): the sync never decides anything from it.
CREATE TABLE skipped_requests (
  request_id TEXT PRIMARY KEY,
  connecteam_user_id INTEGER NOT NULL,
  reason TEXT NOT NULL,
  -- When this reason was first seen.
  since TEXT NOT NULL
) STRICT;
