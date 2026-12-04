BEGIN;

-- The initial supervisor rule was enabled by the seed, without an administrator decision.
-- Preserve explicitly configured rules, including saves that used the original values.
UPDATE pilot_communication_rule
SET enabled = false
WHERE kind = 'lead' AND enabled AND mask = 11 AND from_department = '' AND to_department = ''
  AND NOT EXISTS (
    SELECT 1 FROM pilot_audit
    WHERE action IN ('communication_rule_save', 'communication_rule_delete') AND target = 'lead'
  );

COMMIT;
