# EH's hours are sent, checked against Connecteam's, and held on any mismatch

An EH leave record carries EH's own hours: the `leaverequest/estimate` result for all-day leave, or the start-to-end clock span for a partial-day request. Before anything is created, those hours are compared with the hours Connecteam deducted on approval (`duration`, frozen at approval). If they differ, or EH estimates zero or nothing, the request becomes Held leave and an admin is alerted with both figures. Nothing is written to EH. We chose this because each system works out a "day" from its own schedule. A part-timer's two days can cost 15.2 h in Connecteam and 10 h in pay. Sending either figure alone would make one system silently wrong, so we hold instead of choosing.

## Consequences

- Every mapped Connecteam policy must be in **hours**. The setup check refuses a mapping to a `days` policy, so the check and the Mirrored balance never convert days to hours.
- The tolerance and the admin's options for a held request are decided under errors and alerting.
- UNVERIFIED, to settle with a read-only call before build: what the estimate endpoint returns, and whether it uses the employee's own work pattern or standard hours (`GET /api/v2/business/{businessId}/employee/{employeeId}/leaverequest/estimate?fromDate&toDate&leaveCategoryId`, AU OpenAPI spec, https://api.keypay.com.au/swagger-au.json).
