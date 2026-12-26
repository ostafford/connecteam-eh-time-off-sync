-- Held leave: one row for each reason a request was held (ADR-0028). A record
-- for people and alerts (#7): the sync never decides anything from it.
CREATE TABLE held_leave (
  request_id TEXT NOT NULL,
  -- The Round that would have been sent.
  round INTEGER NOT NULL CHECK (round >= 1),
  -- Such as 'over_balance'. See src/findings.ts.
  reason TEXT NOT NULL,
  connecteam_user_id INTEGER NOT NULL,
  -- JSON: the hours, dates and IDs behind the reason, as last checked.
  figures TEXT NOT NULL,
  -- When this reason appeared. It moves only if the reason clears and comes
  -- back, so request, Round, reason and since together name one alert.
  since TEXT NOT NULL,
  -- When the last check that could judge it started.
  checked_at TEXT NOT NULL,
  -- Null while it's holding the leave.
  cleared_at TEXT,
  PRIMARY KEY (request_id, round, reason)
) STRICT;

-- Leave that was held and is now in EH: each is one "released" notice (#7).
CREATE VIEW released_leave AS
SELECT request_id, round, connecteam_user_id, eh_record_id, claimed_at AS sent_at FROM claims
WHERE eh_record_id IS NOT NULL AND flag IS NULL AND EXISTS (
  SELECT 1 FROM held_leave
  WHERE held_leave.request_id = claims.request_id AND held_leave.round = claims.round
);

-- The safety checks look up everything sent to one EH employee.
CREATE INDEX claims_by_employee ON claims (eh_employee_id);
