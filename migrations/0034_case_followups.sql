BEGIN;
CREATE TABLE case_followup (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id text NOT NULL REFERENCES collection_case(id) ON DELETE CASCADE,
    department text NOT NULL,
    owner_code text NOT NULL,
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
    due_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','cancelled','reassigned')),
    closed_at timestamptz,
    CHECK ((status='open') = (closed_at IS NULL))
);
CREATE UNIQUE INDEX case_followup_one_open ON case_followup(case_id) WHERE status='open';
CREATE INDEX case_followup_owner_due ON case_followup(department,owner_code,due_at,id) WHERE status='open';

-- An old private reminder must never transfer to a new owner or revive on reassignment.
CREATE FUNCTION close_prior_case_followups() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE case_followup SET status='reassigned', closed_at=now()
    WHERE case_id=OLD.id AND status='open';
    RETURN NEW;
END;
$$;
CREATE TRIGGER close_reassigned_followups AFTER UPDATE OF current_assignee, scope_key ON collection_case
FOR EACH ROW WHEN (OLD.current_assignee IS DISTINCT FROM NEW.current_assignee OR OLD.scope_key IS DISTINCT FROM NEW.scope_key)
EXECUTE FUNCTION close_prior_case_followups();
COMMIT;
