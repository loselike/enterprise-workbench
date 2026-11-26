BEGIN;

ALTER TABLE pilot_directory_person ADD COLUMN performance_settlement_admin boolean NOT NULL DEFAULT false;
UPDATE pilot_directory_person SET performance_settlement_admin = true WHERE code = 'E001' AND department = 'team-a';

CREATE TABLE performance_settlement (
    id text PRIMARY KEY,
    department text NOT NULL,
    data_month date NOT NULL CHECK (extract(day FROM data_month) = 1),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    created_by text NOT NULL,
    locked_at timestamptz,
    locked_by text,
    UNIQUE (department, data_month),
    CHECK ((locked_at IS NULL) = (locked_by IS NULL))
);

CREATE TABLE performance_settlement_line (
    settlement_id text NOT NULL REFERENCES performance_settlement(id),
    agent text NOT NULL,
    principal_cents bigint NOT NULL,
    recovered_cents bigint NOT NULL,
    recovery_bps integer NOT NULL,
    commission_cents bigint NOT NULL,
    PRIMARY KEY (settlement_id, agent)
);

CREATE TABLE performance_settlement_adjustment (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    settlement_id text NOT NULL,
    agent text NOT NULL,
    delta_cents bigint NOT NULL CHECK (delta_cents <> 0),
    reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 240),
    actor text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (settlement_id, agent) REFERENCES performance_settlement_line(settlement_id, agent)
);

CREATE INDEX performance_settlement_adjustment_line_idx
    ON performance_settlement_adjustment (settlement_id, agent, id DESC);

COMMIT;
