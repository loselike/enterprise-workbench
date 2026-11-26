BEGIN;

ALTER TABLE pilot_directory_person ADD COLUMN performance_rule_admin boolean NOT NULL DEFAULT false;
UPDATE pilot_directory_person SET performance_rule_admin = true WHERE code = 'E001' AND department = 'team-a';

CREATE TABLE performance_rule_set (
    id text PRIMARY KEY,
    department text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('weight', 'commission')),
    name text NOT NULL,
    principal text NOT NULL,
    case_type text NOT NULL,
    placement text NOT NULL,
    placement_sub text NOT NULL,
    UNIQUE (department, kind, principal, case_type, placement, placement_sub),
    CHECK (kind <> 'weight' OR (principal <> '' AND case_type <> '' AND placement <> ''))
);

CREATE TABLE performance_rule_version (
    rule_id text NOT NULL REFERENCES performance_rule_set(id),
    version integer NOT NULL CHECK (version > 0),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    effective_on date NOT NULL,
    enabled boolean NOT NULL,
    settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
    saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    saved_by text NOT NULL,
    published_at timestamptz,
    published_by text,
    PRIMARY KEY (rule_id, version),
    CHECK ((published_at IS NULL) = (published_by IS NULL))
);

CREATE UNIQUE INDEX performance_rule_one_draft ON performance_rule_version (rule_id) WHERE published_at IS NULL;
CREATE UNIQUE INDEX performance_rule_published_dates ON performance_rule_version (rule_id, effective_on) WHERE published_at IS NOT NULL;

COMMIT;
