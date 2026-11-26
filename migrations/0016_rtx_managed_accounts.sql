BEGIN;
ALTER TABLE workbench_registration
    ADD COLUMN managed_account boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT workbench_registration_managed_account_check
        CHECK (NOT managed_account OR provisioned_code IS NOT NULL);
COMMIT;
